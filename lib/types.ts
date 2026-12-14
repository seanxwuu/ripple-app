/** A piece of background work (making a video, a run of the pipeline) and how far along it is. */
export type Job = {
  id: string;
  kind: string;
  status: "running" | "done" | "error";
  stage: string;
  done: number;
  total: number;
  log: string[];
  stats: Record<string, number>;
  error?: string;
  result?: unknown;
};
