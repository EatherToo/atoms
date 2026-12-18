export interface BuiltWebFile {
  path: string;
  bytes: Uint8Array;
  sha256: string;
  size: number;
}

export interface BuiltMigration {
  id: string;
  sql: string;
  sha256: string;
  size: number;
}

export interface PrebuiltDeploymentRequest {
  releaseId: string;
  projectId: string;
  slug: string;
  template: "frontend" | "fullstack";
  generation: number;
  title: string;
  webFiles: BuiltWebFile[];
  worker?: BuiltWebFile;
  migrations: BuiltMigration[];
  pagesProject?: string;
  workerName?: string;
  databaseId?: string;
}

export interface PrebuiltDeploymentResult {
  url: string;
  apiUrl?: string;
  pagesProject: string;
  pagesDeploymentId: string;
  workerName?: string;
  workerDeploymentId?: string;
  databaseId?: string;
}

export interface PrebuiltDeploymentDriver {
  deploy(request: PrebuiltDeploymentRequest, env: unknown): Promise<PrebuiltDeploymentResult>;
  rollback?(request: PrebuiltRollbackRequest, env: unknown): Promise<PrebuiltDeploymentResult>;
}

export interface PrebuiltRollbackRequest {
  releaseId: string;
  projectId: string;
  slug: string;
  template: "frontend" | "fullstack";
  generation: number;
  url: string;
  pagesProject: string;
  pagesDeploymentId: string;
  workerName?: string;
  workerDeploymentId?: string;
  databaseId?: string;
}
