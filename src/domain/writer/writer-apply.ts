import { classifyUsedBy } from "../../methodology/rules-engine.js";
import { stripSoftBreaks } from "../../util/soft-breaks.js";
import { type ModelProposal, normalizeProposal } from "../proposals.js";
import { groupSpineNodes } from "./canvas-geometry.js";
import {
  BRANCH_BELOW_ACTIVITY_GAP,
  type CachedCanvasVertex,
  MAP_LEFT_MARGIN,
  SPINE_START_X,
  Y_ACTIVITY,
  Y_BO,
  Y_GATEWAY,
} from "./constants.js";
import { toApiObjectType } from "./object-type-map.js";
import { WriterProcessMap } from "./writer-process-map.js";

function vertexSymbolId(v: CachedCanvasVertex): string | undefined {
  return typeof v.symbol === "string" ? v.symbol : v.symbol?.uuid;
}

function vertexObjectType(v: CachedCanvasVertex): string {
  const type = v.objectType ?? (typeof v.symbol === "object" ? v.symbol?.objectType : undefined);
  return (type ?? "").trim().toLowerCase();
}

/**
 * apply_model_proposal: a reviewed proposal written as a new model, rolled back on failure.
 */
export abstract class WriterApply extends WriterProcessMap {
  /**
   * Anchor for a vägval side-branch activity: prefer the main-path activity
   * after the diamond (Ja continuation on spine), else the deciding activity
   * before the diamond. Falls back to the gateway itself.
   */
  protected sideBranchAnchorPlacement(args: {
    gatewayTitle: string;
    chain: Array<{ kind: string; title: string }>;
    vertexByTitle: Map<
      string,
      { vertexId: string; x: number; y: number; width: number; height: number; kind: string }
    >;
    gatewayPlacement: { x: number; y: number; width: number; height: number };
  }): { x: number; y: number; width: number; height: number } {
    const gKey = args.gatewayTitle.toLowerCase();
    const gi = args.chain.findIndex((n) => n.title.toLowerCase() === gKey);
    const pickActivity = (start: number, dir: 1 | -1) => {
      for (let i = start; i >= 0 && i < args.chain.length; i += dir) {
        const n = args.chain[i];
        if (dir === 1 && (n.kind === "or" || n.kind === "and") && i !== gi) {
          break;
        }
        if (n.kind !== "activity") continue;
        const v = args.vertexByTitle.get(n.title.toLowerCase());
        if (v) return v;
      }
      return undefined;
    };
    if (gi >= 0) {
      const after = pickActivity(gi + 1, 1);
      if (after) return after;
      const before = pickActivity(gi - 1, -1);
      if (before) return before;
    }
    return args.gatewayPlacement;
  }

  async applyProposal(args: {
    repositoryId: string;
    languageId: string;
    proposal: ModelProposal;
    permissionGroup?: string;
    owner?: string;
    group?: string;
    modelId?: string;
  }) {
    const proposal = normalizeProposal(args.proposal, this.pack);
    let modelId = args.modelId;
    let createdThisCall = false;
    const results: unknown[] = [];
    const symbolCache = new Map<string, string>();
    const reserved: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];
    const placed: Array<{
      title: string;
      objectType: string;
      symbolId: string;
      vertexId: string;
      kind?: string;
      /** Already on the canvas before this apply; never an orphan of it. */
      reused?: boolean;
    }> = [];

    if (!modelId) {
      const created = await this.createProcessModel({
        repositoryId: args.repositoryId,
        title: proposal.title,
        languageId: args.languageId,
        modelType: proposal.modelType,
        permissionGroup: args.permissionGroup,
        owner: args.owner,
        group: args.group,
      });
      results.push({ createModel: created });
      modelId =
        (created.data as { uuid?: string })?.uuid ??
        (created.data as { model?: { uuid?: string } })?.model?.uuid;
      createdThisCall = Boolean(modelId);
    }

    if (!modelId) {
      throw new Error(
        "Could not resolve modelId from create_process_model response; pass modelId explicitly.",
      );
    }

    try {
      return await this.applyProposalOntoModel({
        ...args,
        modelId,
        proposal,
        results,
        symbolCache,
        reserved,
        placed,
      });
    } catch (err) {
      if (createdThisCall) {
        return this.rollbackCreatedModel(args.repositoryId, modelId, err);
      }
      // Existing modelId: API has no transaction — surface partial progress for recovery.
      const msg = err instanceof Error ? err.message : String(err);
      const added = placed.filter((p) => !p.reused);
      const progress =
        added.length > 0
          ? ` Partial apply on existing model ${modelId}: ${added.length} vertex/vertices already placed (${added
              .slice(0, 8)
              .map((p) => p.title)
              .join(
                ", ",
              )}${added.length > 8 ? ", …" : ""}). Review canvas, delete orphans, or re-apply after fix — no automatic rollback.`
          : ` Apply failed on existing model ${modelId}; no vertices were recorded as placed. Inspect canvas before retry.`;
      throw new Error(`${msg}${progress}`, { cause: err });
    }
  }

  protected async applyProposalOntoModel(args: {
    repositoryId: string;
    languageId: string;
    proposal: ModelProposal;
    permissionGroup?: string;
    owner?: string;
    group?: string;
    modelId: string;
    results: unknown[];
    symbolCache: Map<string, string>;
    reserved: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }>;
    placed: Array<{
      title: string;
      objectType: string;
      symbolId: string;
      vertexId: string;
      kind?: string;
      /** Already on the canvas before this apply; never an orphan of it. */
      reused?: boolean;
    }>;
  }) {
    const proposal = args.proposal;
    const modelId = args.modelId;
    const results = args.results;
    const symbolCache = args.symbolCache;
    const reserved = args.reserved;
    const placed = args.placed;

    const chain = proposal.chain ?? [];
    const activityDetails = proposal.activities ?? [];
    const branches = proposal.branches ?? [];
    // Seed cache from reuseHints + chain[].symbolId so handoff BOs are not re-created
    const seedReuse = (title: string, symbolId: string | undefined, objectType?: string) => {
      if (!symbolId) return;
      const plain = stripSoftBreaks(title).trim().toLowerCase();
      symbolCache.set(plain, symbolId);
      if (objectType) {
        const apiType = toApiObjectType(objectType);
        symbolCache.set(`${apiType}::${plain}`, symbolId);
      }
    };
    for (const [title, sid] of Object.entries(proposal.reuseHints ?? {})) {
      seedReuse(title, sid);
    }
    for (const node of chain) {
      seedReuse(node.title, node.symbolId, node.objectType);
    }
    const detailByTitle = new Map(activityDetails.map((a) => [a.title.toLowerCase(), a]));
    const branchLabel = (fromTitle: string, toTitle: string): string | undefined => {
      const hit = branches.find(
        (b) =>
          b.fromTitle.toLowerCase() === fromTitle.toLowerCase() &&
          b.toTitle.toLowerCase() === toTitle.toLowerCase(),
      );
      return hit?.label?.trim() || undefined;
    };
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const { distance } = this.layoutGaps(repoConfig);

    // Process chevron (top-left). A detail model shows its process once: clickable in the web
    // UI, it tells the reader which process the flow belongs to. Adding to an existing model
    // keeps the chevron that is already there instead of placing the symbol a second time.
    const processTitle = proposal.processTitle ?? proposal.title;
    const processSize = this.sizeFor(repoConfig, "process");
    const canvasNow = await this.getCanvas(args.repositoryId, modelId, { force: true });
    const vertices = canvasNow.vertices ?? [];
    const processChevrons = vertices.filter((v) => vertexObjectType(v) === "process");
    let existingChevron: CachedCanvasVertex | undefined =
      processChevrons.find((v) => (v.x ?? 0) < 80 && (v.y ?? 0) < 80) ?? processChevrons[0];
    let processSymbolId = existingChevron ? vertexSymbolId(existingChevron) : undefined;
    if (!processSymbolId) {
      processSymbolId = await this.resolveOrCreateSymbol({
        repositoryId: args.repositoryId,
        languageId: args.languageId,
        title: processTitle,
        objectType: "process",
        owner: args.owner,
        group: args.group,
        cache: symbolCache,
        preferredSymbolId: proposal.reuseHints?.[processTitle],
      });
      existingChevron = vertices.find((v) => vertexSymbolId(v) === processSymbolId);
    }
    const processVertex = existingChevron?.uuid
      ? existingChevron
      : await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId,
          symbolId: processSymbolId,
          languageId: args.languageId,
          title: processTitle,
          objectType: "process",
          x: 20,
          y: 20,
          width: processSize.width,
          height: processSize.height,
          reserved,
        });
    placed.push({
      title: processTitle,
      objectType: "process",
      symbolId: processSymbolId,
      vertexId: String(processVertex.uuid),
      kind: "process",
      ...(existingChevron?.uuid ? { reused: true } : {}),
    });
    results.push({ processChevron: processVertex });

    // FLOW spine — advance by symbol width + quickdraw left margin
    let previousVertexId: string | undefined;
    let previousTitle: string | undefined;
    let previousKind: string | undefined;
    /** BO that must only feed the next gateway (not also the activity after it). */
    let boLockedToGateway: string | undefined;
    let cursorX = SPINE_START_X;
    const activityVertices = new Map<
      string,
      { vertexId: string; x: number; y: number; width: number; height: number }
    >();
    const vertexByTitle = new Map<
      string,
      { vertexId: string; x: number; y: number; width: number; height: number; kind: string }
    >();
    const connectedPairs = new Set<string>();

    const spineY = (kind: string): number => {
      if (kind === "businessObject") return Y_BO;
      if (kind === "or" || kind === "and") return Y_GATEWAY;
      return Y_ACTIVITY;
    };

    const stackedUnder = new Map<string, string[]>();
    const spineGroups = groupSpineNodes(
      chain.map((n) => ({ ...n, kind: n.kind === "businessObject" ? "businessObject" : n.kind })),
    );
    // groupSpineNodes only groups kind==="businessObject"; other kinds stay as steps
    const gapY = Math.max(distance.bottom, 12);

    const placeChainBo = async (
      node: (typeof chain)[number],
      x: number,
      y: number,
      onSpine: boolean,
    ) => {
      const size = this.sizeFor(repoConfig, node.objectType);
      const symbolId = await this.resolveOrCreateSymbol({
        repositoryId: args.repositoryId,
        languageId: args.languageId,
        title: node.title,
        objectType: node.objectType,
        owner: args.owner,
        group: args.group,
        cache: symbolCache,
        preferredSymbolId: node.symbolId,
      });
      const vertex = await this.placeVertex({
        repositoryId: args.repositoryId,
        modelId,
        symbolId,
        languageId: args.languageId,
        title: node.title,
        objectType: node.objectType,
        x,
        y,
        width: size.width,
        height: size.height,
        reserved,
        spineAlign: onSpine,
      });
      const vertexId = String(vertex.uuid);
      const usedX = vertex.x ?? x;
      const usedY = vertex.y ?? y;
      placed.push({
        title: node.title,
        objectType: node.objectType,
        symbolId,
        vertexId,
        kind: node.kind,
      });
      vertexByTitle.set(node.title.toLowerCase(), {
        vertexId,
        x: usedX,
        y: usedY,
        width: size.width,
        height: size.height,
        kind: node.kind,
      });
      return { vertexId, x: usedX, y: usedY, width: size.width, height: size.height };
    };

    for (const group of spineGroups) {
      if (group.type === "bo-group") {
        const items = group.items as typeof chain;
        const primaryNode = items[0];
        const boSize = this.sizeFor(repoConfig, primaryNode.objectType);
        const y = spineY("businessObject");
        const primary = await placeChainBo(primaryNode, cursorX, y, true);

        if (previousVertexId && previousTitle) {
          const label =
            previousKind === "or" || previousKind === "and"
              ? branchLabel(previousTitle, primaryNode.title)
              : undefined;
          const edge = await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId,
            fromVertexId: previousVertexId,
            toVertexId: primary.vertexId,
            edgeType: "flow",
            languageId: args.languageId,
            label,
          });
          connectedPairs.add(`${previousTitle.toLowerCase()}→${primaryNode.title.toLowerCase()}`);
          results.push({ flow: edge });
        }

        const stackedIds: string[] = [];
        const prevWasStep =
          previousKind === "activity" ||
          previousKind === "or" ||
          previousKind === "and" ||
          previousKind === "process";
        for (let si = 1; si < items.length; si++) {
          const extra = items[si];
          const sx = primary.x;
          const sy = Math.round(
            primary.y + primary.height + gapY + (si - 1) * (boSize.height + gapY),
          );
          const stacked = await placeChainBo(extra, sx, sy, false);
          stackedIds.push(stacked.vertexId);
          if (prevWasStep && previousVertexId) {
            await this.createCanvasEdge({
              repositoryId: args.repositoryId,
              modelId,
              fromVertexId: previousVertexId,
              toVertexId: stacked.vertexId,
              edgeType: "flow",
              languageId: args.languageId,
            });
            if (previousTitle === undefined) {
              throw new Error("Missing title for previous process step");
            }
            connectedPairs.add(`${previousTitle.toLowerCase()}→${extra.title.toLowerCase()}`);
          }
        }
        stackedUnder.set(primary.vertexId, stackedIds);
        previousVertexId = primary.vertexId;
        previousTitle = primaryNode.title;
        previousKind = "businessObject";
        cursorX = primary.x + primary.width + distance.left;
        continue;
      }

      const node = group.item as (typeof chain)[number];
      const size = this.sizeFor(repoConfig, node.objectType);
      const x = cursorX;
      const y = spineY(node.kind);
      const symbolId = await this.resolveOrCreateSymbol({
        repositoryId: args.repositoryId,
        languageId: args.languageId,
        title: node.title,
        objectType: node.objectType,
        owner: args.owner,
        group: args.group,
        cache: symbolCache,
        preferredSymbolId: node.symbolId,
      });
      const vertex = await this.placeVertex({
        repositoryId: args.repositoryId,
        modelId,
        symbolId,
        languageId: args.languageId,
        title: node.title,
        objectType: node.objectType,
        x,
        y,
        width: size.width,
        height: size.height,
        reserved,
        spineAlign: true,
      });
      const vertexId = String(vertex.uuid);
      const usedX = vertex.x ?? x;
      const usedY = vertex.y ?? y;
      placed.push({
        title: node.title,
        objectType: node.objectType,
        symbolId,
        vertexId,
        kind: node.kind,
      });
      vertexByTitle.set(node.title.toLowerCase(), {
        vertexId,
        x: usedX,
        y: usedY,
        width: size.width,
        height: size.height,
        kind: node.kind,
      });

      if (previousVertexId && previousTitle) {
        const label =
          previousKind === "or" || previousKind === "and"
            ? branchLabel(previousTitle, node.title)
            : undefined;
        if (previousKind === "businessObject") {
          // BO → gateway locks the BO so we never also fan it to the next activity
          if (node.kind === "or" || node.kind === "and") {
            boLockedToGateway = previousVertexId;
          }
          if (node.kind === "activity" && boLockedToGateway === previousVertexId) {
            // Skip BO→activity; value stream goes BO→gateway→…
            results.push({
              flowSkipped: `Avoid BO→${node.title} while BO feeds a vägval`,
            });
          } else {
            const incoming = [previousVertexId, ...(stackedUnder.get(previousVertexId) ?? [])];
            for (const fromId of incoming) {
              const edge = await this.createCanvasEdge({
                repositoryId: args.repositoryId,
                modelId,
                fromVertexId: fromId,
                toVertexId: vertexId,
                edgeType: "flow",
                languageId: args.languageId,
                label: fromId === previousVertexId ? label : undefined,
              });
              results.push({ flow: edge });
            }
            connectedPairs.add(`${previousTitle.toLowerCase()}→${node.title.toLowerCase()}`);
          }
        } else {
          const edge = await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId,
            fromVertexId: previousVertexId,
            toVertexId: vertexId,
            edgeType: "flow",
            languageId: args.languageId,
            label,
          });
          connectedPairs.add(`${previousTitle.toLowerCase()}→${node.title.toLowerCase()}`);
          results.push({ flow: edge });
          if (previousKind === "or" || previousKind === "and") {
            boLockedToGateway = undefined;
          }
        }
      }
      previousVertexId = vertexId;
      previousTitle = node.title;
      previousKind = node.kind;
      if (node.kind === "activity") {
        activityVertices.set(node.title.toLowerCase(), {
          vertexId,
          x: usedX,
          y: usedY,
          width: size.width,
          height: size.height,
        });
      }
      cursorX = usedX + size.width + distance.left;
    }

    // Process-level secondaryOutputs: stack under primary terminal BO (multi-output)
    const spineSecondary = proposal.secondaryOutputs ?? [];
    if (spineSecondary.length) {
      const lastBo = [...placed]
        .reverse()
        .find((p) => p.kind === "businessObject" || p.objectType === "businessObject");
      const lastAct = [...chain].reverse().find((n) => n.kind === "activity");
      const actPlacement = lastAct ? activityVertices.get(lastAct.title.toLowerCase()) : undefined;
      if (lastBo && actPlacement) {
        const boSize = this.sizeFor(repoConfig, "businessObject");
        const stackGap = Math.max(distance.bottom, 24);
        const primaryV = vertexByTitle.get(lastBo.title.toLowerCase());
        const baseX = primaryV?.x ?? 0;
        const baseY = (primaryV?.y ?? Y_BO) + boSize.height + stackGap;
        for (let i = 0; i < spineSecondary.length; i++) {
          const outTitle = spineSecondary[i];
          const ox = baseX;
          const oy = baseY + i * (boSize.height + stackGap);
          const outSymbolId = await this.resolveOrCreateSymbol({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            title: outTitle,
            objectType: "businessObject",
            owner: args.owner,
            group: args.group,
            cache: symbolCache,
          });
          const outVertex = await this.placeVertex({
            repositoryId: args.repositoryId,
            modelId,
            symbolId: outSymbolId,
            languageId: args.languageId,
            title: outTitle,
            objectType: "businessObject",
            x: ox,
            y: oy,
            width: boSize.width,
            height: boSize.height,
            reserved,
          });
          const outId = String(outVertex.uuid);
          placed.push({
            title: outTitle,
            objectType: "businessObject",
            symbolId: outSymbolId,
            vertexId: outId,
            kind: "businessObject",
          });
          await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId,
            fromVertexId: actPlacement.vertexId,
            toVertexId: outId,
            edgeType: "flow",
            languageId: args.languageId,
          });
          results.push({ secondaryOutputBo: outTitle });
        }
      }
    }

    // Side branches from gateways — only for targets NOT already ahead on the spine
    let branchSlot = 0;
    for (const b of branches) {
      const pairKey = `${b.fromTitle.toLowerCase()}→${b.toTitle.toLowerCase()}`;
      if (connectedPairs.has(pairKey)) {
        continue;
      }
      const from = vertexByTitle.get(b.fromTitle.toLowerCase());
      if (!from) {
        results.push({
          branchSkipped: `fromTitle not placed: ${b.fromTitle}`,
        });
        continue;
      }

      let to = vertexByTitle.get(b.toTitle.toLowerCase());
      // Target already on the main spine ahead of the gateway → spine FLOW is enough;
      // drawing gateway→forward target crosses through other objects (spaghetti).
      if (to && to.x > from.x + 20 && Math.abs(to.y - from.y) < 100) {
        results.push({
          branchSkipped: `Target "${b.toTitle}" already on spine ahead of "${b.fromTitle}" — no cross-edge`,
        });
        connectedPairs.add(pairKey);
        continue;
      }

      if (!to) {
        const toKind = b.toKind ?? "activity";
        const toOt =
          b.objectType ??
          (toKind === "businessObject"
            ? "businessObject"
            : toKind === "or"
              ? "or"
              : toKind === "and"
                ? "and"
                : "activity");
        const size = this.sizeFor(repoConfig, toOt);
        // Align under main-path activity (Ja successor, else deciding activity) — not under the diamond.
        // Centering on the gateway makes FLOW exit left/back through the rule symbol.
        const anchor = this.sideBranchAnchorPlacement({
          gatewayTitle: b.fromTitle,
          chain,
          vertexByTitle,
          gatewayPlacement: from,
        });
        const rawX = Math.round(anchor.x + (anchor.width - size.width) / 2);
        const x = Math.max(MAP_LEFT_MARGIN, rawX);
        const y =
          Math.round(anchor.y + BRANCH_BELOW_ACTIVITY_GAP) +
          branchSlot * (size.height + Math.max(distance.bottom, 24));
        branchSlot += 1;
        const symbolId = await this.resolveOrCreateSymbol({
          repositoryId: args.repositoryId,
          languageId: args.languageId,
          title: b.toTitle,
          objectType: toOt,
          owner: args.owner,
          group: args.group,
          cache: symbolCache,
        });
        const vertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId,
          symbolId,
          languageId: args.languageId,
          title: b.toTitle,
          objectType: toOt,
          x,
          y,
          width: size.width,
          height: size.height,
          reserved,
        });
        const vertexId = String(vertex.uuid);
        const usedX = vertex.x ?? x;
        const usedY = vertex.y ?? y;
        placed.push({
          title: b.toTitle,
          objectType: toOt,
          symbolId,
          vertexId,
          kind: toKind,
        });
        to = {
          vertexId,
          x: usedX,
          y: usedY,
          width: size.width,
          height: size.height,
          kind: toKind,
        };
        vertexByTitle.set(b.toTitle.toLowerCase(), to);
        if (toKind === "activity") {
          activityVertices.set(b.toTitle.toLowerCase(), {
            vertexId,
            x: usedX,
            y: usedY,
            width: size.width,
            height: size.height,
          });
          // Dead-end branch activities need an output BO (value artefact).
          // Prefer branch.outputTitle / secondaryOutputs from propose (Nej-side Output:).
          const outTitles = [b.outputTitle, ...(b.secondaryOutputs ?? [])].filter(
            (t): t is string => Boolean(t?.trim()),
          );
          if (outTitles.length === 0) {
            outTitles.push(`${b.toTitle} result`);
          }
          const boSize = this.sizeFor(repoConfig, "businessObject");
          const primaryOx = Math.round(usedX + size.width + distance.left);
          const primaryOy = Math.round(usedY + Math.floor((size.height - boSize.height) / 2));
          const stackGap = Math.max(distance.bottom, 24);
          for (let i = 0; i < outTitles.length; i++) {
            const outTitle = outTitles[i];
            const ox = primaryOx;
            const oy = primaryOy + i * (boSize.height + stackGap);
            const outSymbolId = await this.resolveOrCreateSymbol({
              repositoryId: args.repositoryId,
              languageId: args.languageId,
              title: outTitle,
              objectType: "businessObject",
              owner: args.owner,
              group: args.group,
              cache: symbolCache,
            });
            const outVertex = await this.placeVertex({
              repositoryId: args.repositoryId,
              modelId,
              symbolId: outSymbolId,
              languageId: args.languageId,
              title: outTitle,
              objectType: "businessObject",
              x: ox,
              y: oy,
              width: boSize.width,
              height: boSize.height,
              reserved,
            });
            const outId = String(outVertex.uuid);
            placed.push({
              title: outTitle,
              objectType: "businessObject",
              symbolId: outSymbolId,
              vertexId: outId,
              kind: "businessObject",
            });
            await this.createCanvasEdge({
              repositoryId: args.repositoryId,
              modelId,
              fromVertexId: vertexId,
              toVertexId: outId,
              edgeType: "flow",
              languageId: args.languageId,
            });
            results.push({ branchOutputBo: outTitle });
          }
        }
      }

      const edge = await this.createCanvasEdge({
        repositoryId: args.repositoryId,
        modelId,
        fromVertexId: from.vertexId,
        toVertexId: to.vertexId,
        edgeType: "flow",
        languageId: args.languageId,
        label: b.label,
      });
      connectedPairs.add(pairKey);
      results.push({ branchFlow: edge });
    }

    // RACI / CONTROLS / IS_USED_BY — pack per side so icons do not stack.
    // Include side-branch activities (Nej path): they are in activityVertices but not on chain.
    const satelliteActivityKeys = new Set<string>([
      ...chain.filter((n) => n.kind === "activity").map((n) => n.title.toLowerCase()),
      ...branches
        .filter((b) => (b.toKind ?? "activity") === "activity")
        .map((b) => b.toTitle.toLowerCase()),
    ]);
    for (const activityKey of satelliteActivityKeys) {
      const activityPlacement = activityVertices.get(activityKey);
      if (!activityPlacement) continue;
      const detail = detailByTitle.get(activityKey);
      if (!detail) continue;

      const activityBox = {
        x: activityPlacement.x,
        y: activityPlacement.y,
        width: activityPlacement.width,
        height: activityPlacement.height,
      };
      const activityVertexId = activityPlacement.vertexId;
      const sideGap = Math.max(distance.bottom, distance.top, 12);

      type Sat = {
        title: string;
        objectType: string;
        edgeType: string;
        kind: string;
        width: number;
        height: number;
      };

      const topSats: Sat[] = detail.controlledBy.map((docTitle) => {
        const objectType = detail.controlledByTypes?.[docTitle] ?? "core_document";
        const size = this.sizeFor(repoConfig, objectType);
        return {
          title: docTitle,
          objectType,
          edgeType: "controls",
          kind: "controls",
          width: size.width,
          height: size.height,
        };
      });

      const roleSats: Sat[] = detail.performers.map((performer) => {
        const size = this.sizeFor(repoConfig, "role");
        return {
          title: performer,
          objectType: "role",
          edgeType: "raciresponsible",
          kind: "performer",
          width: size.width,
          height: size.height,
        };
      });
      const otherBottomSats: Sat[] = detail.usedBy.map((usedTitle) => {
        const usedType = detail.usedByTypes?.[usedTitle] ?? classifyUsedBy(usedTitle);
        const size = this.sizeFor(repoConfig, usedType);
        return {
          title: usedTitle,
          objectType: usedType,
          edgeType: "isusedby",
          kind: "usedBy",
          width: size.width,
          height: size.height,
        };
      });

      const placeOne = async (
        sat: Sat,
        pos: { x: number; y: number },
        edgeAttachSide: "top" | "bottom",
      ): Promise<void> => {
        const symbolId = await this.resolveOrCreateSymbol({
          repositoryId: args.repositoryId,
          languageId: args.languageId,
          title: sat.title,
          objectType: sat.objectType,
          owner: args.owner,
          group: args.group,
          cache: symbolCache,
        });
        const satVertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId,
          symbolId,
          languageId: args.languageId,
          title: sat.title,
          objectType: sat.objectType,
          x: pos.x,
          y: pos.y,
          width: sat.width,
          height: sat.height,
          edgeAttachSide,
          reserved,
        });
        await this.createCanvasEdge({
          repositoryId: args.repositoryId,
          modelId,
          fromVertexId: String(satVertex.uuid),
          toVertexId: activityVertexId,
          edgeType: sat.edgeType,
          languageId: args.languageId,
        });
        placed.push({
          title: sat.title,
          objectType: sat.objectType,
          symbolId,
          vertexId: String(satVertex.uuid),
          kind: sat.kind,
        });
      };

      // Top: CONTROLS docs, pack centered above
      if (topSats.length > 0) {
        const packItems = topSats.map((s) => {
          const lab = this.measureOutsideLabel(s.title);
          return {
            width: Math.max(s.width, lab.width),
            height: s.height,
          };
        });
        const positions = this.packAroundActivity({
          activity: activityBox,
          side: "top",
          items: packItems,
          gap: sideGap,
        });
        for (let i = 0; i < topSats.length; i++) {
          const sat = topSats[i];
          const pos = positions[i];
          const pack = packItems[i];
          if (!sat || !pos || !pack) continue;
          await placeOne(
            sat,
            {
              x: pos.x + Math.floor((pack.width - sat.width) / 2),
              y: pos.y,
            },
            "bottom",
          );
        }
      }

      // Bottom: primary role centered; apps/extra nest to the RIGHT (never stacked)
      const withPack = (s: Sat, index: number) => ({
        id: `${s.kind}:${s.title}:${index}`,
        title: s.title,
        width: s.width,
        height: s.height,
        packWidth: Math.max(s.width, this.measureOutsideLabel(s.title).width),
      });
      const rolePacked = roleSats.map(withPack);
      const otherPacked = otherBottomSats.map((s, i) => withPack(s, roleSats.length + i));
      const bottomPositions = this.layoutBottomSatellites({
        activity: activityBox,
        roles: rolePacked,
        others: otherPacked,
        gap: sideGap,
      });
      const orderedSats = [...roleSats, ...otherBottomSats];
      const packedAll = [...rolePacked, ...otherPacked];
      for (let i = 0; i < packedAll.length; i++) {
        const packed = packedAll[i];
        const sat = orderedSats[i];
        const pos = bottomPositions.get(packed.id);
        if (!sat || !pos) continue;
        await placeOne(sat, pos, "top");
      }
    }

    const boCount = chain.filter((n) => n.kind === "businessObject").length;
    const placedBoCount = placed.filter(
      (p) => p.kind === "businessObject" || p.objectType === "businessObject",
    ).length;
    const missingBos = boCount === 0 || placedBoCount === 0;
    if (missingBos) {
      throw new Error(
        `apply_model_proposal produced 0 business objects on FLOW (chainBusinessObjectCount=${boCount}, ` +
          `placed=${placedBoCount}, modelId=${modelId}, placedVertices=${placed.length}). ` +
          `Fix chain (BO→activity→BO) / reuseHints and re-apply, or add BOs with set_step_io. ` +
          `Do NOT treat this as done. Partial vertices may remain on the canvas — review and clean up.`,
      );
    }
    return {
      data: {
        modelId,
        placed,
        chainLength: chain.length,
        activityCount: activityDetails.length,
        businessObjectCount: placedBoCount,
        chainBusinessObjectCount: boCount,
        branchCount: branches.length,
        linked: {
          performers: placed.filter((p) => p.kind === "performer").length,
          controls: placed.filter((p) => p.kind === "controls").length,
          usedBy: placed.filter((p) => p.kind === "usedBy").length,
        },
        skipped: args.results.flatMap((r) => {
          const why = (r as { branchSkipped?: string }).branchSkipped;
          return why ? [why] : [];
        }),
        ok: true,
      },
      methodologyNotes: [
        ...(proposal.methodologyNotes ?? []),
        "Applied FLOW chain, RACI_RESPONSIBLE, CONTROLS and IS_USED_BY with reuse-first symbols.",
        "FLOW on activities/processes: left-in / right-out. Roles: one placement under each responsible activity (shared symbol, never fan-out edges).",
        "Multiple FLOW I/O BOs: primary on spine; extras stacked below with edges to activity left / from activity right.",
        ...(branches.length
          ? [
              "Applied gateway branches with FLOW edge labels (Ja/Nej). Side targets align under the main-path activity (not under the diamond) with space for RACI/apps.",
            ]
          : []),
        "Always verify: businessObjectCount > 0, then describe_process + review_process_model before reporting done.",
      ],
      namingChecks: proposal.namingChecks,
      nextSuggestedTools: ["describe_process", "review_process_model", "get_process_flow"],
    };
  }
}
