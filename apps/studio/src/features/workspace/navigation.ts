export const routeFor = {
  home: "/",
  projects: "/projects",
  workspace: (projectId: string) => `/p/${projectId}`,
  preview: (projectId: string) => `/p/${projectId}/preview`,
};
