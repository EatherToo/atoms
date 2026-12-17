export const routeFor = {
  home: "/",
  projects: "/projects",
  templates: "/templates",
  discover: "/discover",
  workspace: (projectId: string) => `/p/${projectId}`,
  preview: (projectId: string) => `/p/${projectId}/preview`,
};
