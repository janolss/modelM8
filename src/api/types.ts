/** Lightweight OpenAPI-aligned types used by domain services. */

export interface Page<T> {
  startAt?: number;
  maxResults?: number;
  total?: number;
  data?: T[];
}

export interface LocalizedTitle {
  title?: string;
  rawTitle?: string;
  /**
   * Non-default language only. true = confirmed translation (GUI globe OFF);
   * false/omitted = not translated (GUI Translation status globe ON).
   * Default language omits the field. MCP update_titles / confirm_translations set true.
   */
  translated?: boolean;
  [key: string]: unknown;
}

export interface ModelView {
  uuid?: string;
  modelType?: string;
  titles?: Record<string, LocalizedTitle>;
  version?: number;
  [key: string]: unknown;
}

export interface SymbolView {
  uuid?: string;
  objectType?: string;
  titles?: Record<string, LocalizedTitle>;
  documents?: unknown[];
  breakdowns?: unknown[];
  [key: string]: unknown;
}

export interface VertexView {
  uuid?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  symbol?: string | SymbolView;
  objectType?: string;
  layer?: string;
  labels?: Record<string, LocalizedTitle>;
  inputs?: unknown[];
  outputs?: unknown[];
  breakdowns?: unknown[];
  hasDocument?: boolean;
  /** True on the vertex in the symbol's home model. */
  owningDataObject?: boolean;
  [key: string]: unknown;
}

export interface EdgeView {
  uuid?: string;
  edgeType?: string;
  fromVertex?: string;
  toVertex?: string;
  /** Orthogonal control points (canvas routing). */
  points?: Array<{ x?: number; y?: number }>;
  labels?: Record<
    string,
    {
      title?: string;
      rawTitle?: string;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      translated?: boolean;
    }
  >;
  breakdowns?: unknown[];
  [key: string]: unknown;
}

export interface CanvasDto {
  workflowState?: string;
  vertices?: VertexView[];
  edges?: EdgeView[];
  layerZOrder?: string[];
  swimlaneSettings?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface BreakdownView {
  uuid?: string;
  symbol?: unknown;
  edge?: unknown;
  [key: string]: unknown;
}

export interface DocumentRootView {
  uuid?: string;
  titles?: Record<string, LocalizedTitle>;
  type?: string;
  key?: string;
  value?: string;
  [key: string]: unknown;
}

export interface DocumentTypeView {
  uuid?: string;
  titles?: Record<string, LocalizedTitle>;
  [key: string]: unknown;
}

export interface FlowStepRef {
  vertexId?: string;
  symbolId?: string;
  objectType?: string;
  title?: string;
}

export interface FlowStep {
  vertexId?: string;
  symbolId?: string;
  objectType?: string;
  title?: string;
  /** The title in every language of the repository, where the canvas gives more than one. */
  titles?: string[];
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  hasDocument?: boolean;
  documents?: Array<{ id: string; title?: string }>;
  inputs?: FlowStepRef[];
  outputs?: FlowStepRef[];
  responsible?: FlowStepRef[];
  applications?: FlowStepRef[];
  /** Governing/steering documents (CONTROLS edges), e.g. checklists */
  controls?: FlowStepRef[];
  controlledBy?: FlowStepRef[];
  otherRelations?: Array<FlowStepRef & { edgeType?: string; direction?: string }>;
  outgoing?: Array<{
    edgeId?: string;
    edgeType?: string;
    toVertexId?: string;
    toTitle?: string;
    toObjectType?: string;
  }>;
}
