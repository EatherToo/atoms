import { handleRequest } from "./app";

export default {
  fetch(request: Request): Promise<Response> {
    return handleRequest(request);
  },
};
