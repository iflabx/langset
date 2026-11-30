import { isIP } from "node:net";

export const webhookPath = "/api/evaluation/remote-trigger";
export const socketPeer = (ip: string) =>
  ip.toLowerCase().replace(/^::ffff:(?=\d)/u, "");
export function webhookDeployment(
  origin: string | undefined,
  peers: string | undefined,
) {
  if (!origin || !peers) return;
  const allowed = peers.split(",").map((ip) => socketPeer(ip.trim()));
  if (!allowed.every((ip) => isIP(ip))) return;
  try {
    const url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    )
      return;
    return { url: url.origin + webhookPath, peers: allowed };
  } catch {
    return;
  }
}
