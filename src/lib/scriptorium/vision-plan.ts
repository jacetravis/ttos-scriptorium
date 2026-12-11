/** Whether a vision request is allowed to leave the browser. */
export function visionRequestPlan(input: { consent: boolean; configured: boolean | null; sourcePresent: boolean }): {
  call: boolean;
  reason: string;
} {
  if (!input.consent) return { call: false, reason: "Vision transmission is off. The photograph was not sent." };
  if (input.configured === false) return { call: false, reason: "Grok vision is not available. The in-browser fit still runs." };
  if (!input.sourcePresent) return { call: false, reason: "The source was not on the published batch, so vision was not called." };
  return { call: true, reason: "Request a geometric proposal for this source." };
}
