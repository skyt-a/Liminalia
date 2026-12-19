export interface KnowledgePlace {
  file: string;
  line: number;
}

export interface KnowledgeRoute {
  id: number;
  choices: (KnowledgePlace & { text: string })[];
}

export interface KnowledgeFinding {
  character: string;
  route: number;
  known: string[];
  unknown: string[];
  address: string;
  evidence: KnowledgePlace[];
}

export interface KnowledgeResult {
  routes: KnowledgeRoute[];
  findings: KnowledgeFinding[];
  warnings: { character: string; routes: number[]; issue: string; suggestion: string }[];
  limited: boolean;
  changed: boolean;
}
