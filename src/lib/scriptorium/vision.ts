import { createServerFn } from "@tanstack/react-start";

export const visionAvailability = createServerFn({ method: "GET" }).handler(async () => {
  const { visionStatus, probeVision } = await import("./vision.server.ts");
  const status = visionStatus();
  if (!status.configured) return { ...status, working: false, detail: "Built-in Grok vision is not configured in this environment." };
  const probe = await probeVision();
  return { ...status, working: probe.working, detail: probe.detail };
});

export const proposeBoundary = createServerFn({ method: "POST" })
  .validator((input: { imageBase64: string; width: number; height: number }) => {
    if (!input || typeof input.imageBase64 !== "string") throw new Error("Missing image.");
    if (input.imageBase64.length < 32 || input.imageBase64.length > 1_800_000) {
      throw new Error("The vision thumbnail is missing or too large.");
    }
    if (!Number.isFinite(input.width) || !Number.isFinite(input.height) || input.width < 8 || input.height < 8) {
      throw new Error("Missing image dimensions.");
    }
    return input;
  })
  .handler(async ({ data }) => {
    const { requestBoundary } = await import("./vision.server.ts");
    return requestBoundary(data);
  });
