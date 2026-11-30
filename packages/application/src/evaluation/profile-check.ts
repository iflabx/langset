import { request as requestHttp, type IncomingMessage } from "node:http";
import { request as requestHttps } from "node:https";
import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import type { Config } from "../../../infrastructure/src/config.js";
import { isPlainObject } from "../server/support.js";
import {
  EvaluationProfileError,
  type ProfileSecret,
  type ProfileSettings,
} from "./profile-types.js";

const denied = new BlockList();
denied.addSubnet("0.0.0.0", 8);
denied.addSubnet("169.254.0.0", 16);
denied.addSubnet("224.0.0.0", 4);
denied.addAddress("100.100.100.200");
denied.addAddress("255.255.255.255");
denied.addAddress("::", "ipv6");
denied.addSubnet("fe80::", 10, "ipv6");
denied.addSubnet("ff00::", 8, "ipv6");
denied.addAddress("fd00:ec2::254", "ipv6");

function forbiddenAddress(address: string) {
  const family = isIP(address);
  return family !== 0 && denied.check(address, family === 4 ? "ipv4" : "ipv6");
}

function canonicalEndpoint(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.href.includes("?") ||
      url.href.includes("#")
    )
      return;
    url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
    return url;
  } catch {
    return;
  }
}

const nonPublic = new BlockList();
for (const [prefix, length] of [
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["240.0.0.0", 4],
] as const)
  nonPublic.addSubnet(prefix, length);
for (const [prefix, length] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  nonPublic.addSubnet(prefix, length, "ipv6");
const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");

function forbiddenPublicAddress(address: string) {
  if (forbiddenAddress(address)) return true;
  return isIP(address) === 6
    ? !globalIPv6.check(address, "ipv6") || nonPublic.check(address, "ipv6")
    : nonPublic.check(address);
}

function explicitlyAllowed(url: URL, config: Config) {
  return config.evaluationAllowedEndpoints.some(
    (entry) => canonicalEndpoint(entry)?.href === url.href,
  );
}

export function langfusePublicOnly(endpoint: string, config: Config) {
  const url = canonicalEndpoint(endpoint);
  return !url || !explicitlyAllowed(url, config);
}

export function allowedEvaluationEndpoint(
  value: string,
  config: Config,
  kind: ProfileSettings["kind"] = "application",
): string {
  const url = canonicalEndpoint(value);
  if (!url)
    throw new EvaluationProfileError(422, "evaluation_endpoint_invalid");
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const database = new URL(config.databaseUrl);
  const listed = explicitlyAllowed(url, config);
  const appHost =
    kind === "langfuse" && !listed ? new URL(config.appOrigin).hostname : "";
  if (
    host === "metadata.google.internal" ||
    host === "instance-data" ||
    forbiddenAddress(host) ||
    ["2375", "2376", "3306", "5432", "6379", "9000", "9001", "27017"].includes(
      port,
    ) ||
    (host === database.hostname && port === (database.port || "5432")) ||
    (host === config.minio.endPoint && port === String(config.minio.port)) ||
    (!listed &&
      (kind !== "langfuse" ||
        url.protocol !== "https:" ||
        host.replace(/\.$/u, "") === appHost.replace(/\.$/u, "") ||
        (isIP(host)
          ? forbiddenPublicAddress(host)
          : !host.replace(/\.$/u, "").includes("."))))
  ) {
    throw new EvaluationProfileError(422, "evaluation_endpoint_not_allowed");
  }
  return url.href.replace(/\/$/u, "");
}

type CheckCode =
  | "dify_identity_verified"
  | "langgraph_identity_verified"
  | "langfuse_read_verified"
  | "manual_identity_required"
  | "manual_identity_confirmed"
  | "evaluation_credentials_required"
  | "evaluation_endpoint_invalid"
  | "evaluation_endpoint_not_allowed"
  | "evaluation_identity_mismatch"
  | "evaluation_project_ambiguous"
  | "evaluation_protocol_mismatch"
  | "evaluation_check_unauthorized"
  | "evaluation_check_redirect"
  | "evaluation_check_tls"
  | "evaluation_check_timeout"
  | "evaluation_check_unavailable";

function checkedLookup(publicOnly: boolean): LookupFunction {
  return (host, options, callback) => {
    lookup(host, { all: true }, (error, addresses) => {
      if (error) return callback(error, "", 0);
      if (
        !addresses.length ||
        addresses.some(({ address }) =>
          publicOnly
            ? forbiddenPublicAddress(address)
            : forbiddenAddress(address),
        )
      ) {
        return callback(
          Object.assign(new Error("Address denied"), {
            code: "EVALUATION_ADDRESS_DENIED",
          }),
          "",
          0,
        );
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

export class EvaluationHttpError extends Error {
  constructor(
    readonly code: CheckCode,
    readonly status?: number,
  ) {
    super(code);
  }
}

export function requestEvaluationResponse(
  url: URL,
  authorization: string | undefined,
  signal: AbortSignal,
  options: {
    body?: string | Buffer;
    accept: string;
    contentType?: string;
    contentEncoding?: string;
    sessionToken?: string;
    apiKey?: string;
    publicOnly?: boolean;
  },
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/gu, "");
    const publicOnly = options.publicOnly === true;
    if (
      publicOnly &&
      (url.protocol !== "https:" ||
        (isIP(host) && forbiddenPublicAddress(host)))
    ) {
      reject(new EvaluationHttpError("evaluation_endpoint_not_allowed"));
      return;
    }
    const send = url.protocol === "https:" ? requestHttps : requestHttp;
    const request = send(
      url,
      {
        method: options.body === undefined ? "GET" : "POST",
        agent: false,
        lookup: checkedLookup(publicOnly),
        signal,
        headers: {
          ...(authorization && { authorization }),
          ...(options.apiKey && { "x-api-key": options.apiKey }),
          ...(options.sessionToken && {
            "x-session-token": options.sessionToken,
          }),
          accept: options.accept,
          ...(options.body === undefined
            ? {}
            : {
                "content-type": options.contentType ?? "application/json",
                "content-length": Buffer.byteLength(options.body),
                ...(options.contentEncoding && {
                  "content-encoding": options.contentEncoding,
                }),
              }),
        },
        ...(url.protocol === "https:" && { rejectUnauthorized: true }),
      },
      resolve,
    );
    request.on("error", reject);
    request.end(options.body);
  });
}

export async function requestEvaluationJson(
  url: URL,
  authorization: string | undefined,
  signal: AbortSignal,
  options: {
    body?: Record<string, unknown>;
    maxResponseBytes?: number;
    sessionToken?: string;
    apiKey?: string;
    publicOnly?: boolean;
  } = {},
): Promise<unknown> {
  const response = await requestEvaluationResponse(url, authorization, signal, {
    accept: "application/json",
    sessionToken: options.sessionToken,
    apiKey: options.apiKey,
    publicOnly: options.publicOnly,
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
  return new Promise((resolve, reject) => {
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      response.destroy();
      return reject(
        new EvaluationHttpError(
          status >= 300 && status < 400
            ? "evaluation_check_redirect"
            : status === 401 || status === 403
              ? "evaluation_check_unauthorized"
              : "evaluation_check_unavailable",
          status,
        ),
      );
    }
    if (
      !/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/iu.test(
        response.headers["content-type"] ?? "",
      )
    ) {
      response.destroy();
      return reject(new EvaluationHttpError("evaluation_protocol_mismatch"));
    }
    const chunks: Buffer[] = [];
    let length = 0;
    response.on("error", reject);
    response.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > (options.maxResponseBytes ?? 64 * 1024)) {
        reject(new EvaluationHttpError("evaluation_check_unavailable"));
        response.destroy();
      } else chunks.push(chunk);
    });
    response.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new EvaluationHttpError("evaluation_protocol_mismatch"));
      }
    });
  });
}

type Target = {
  name: string;
  assistantId?: string;
  remoteProjectId?: string;
  mode?: "chat" | "chatflow";
};

function reflectsCredential(
  value: string,
  credential: ProfileSecret,
  authorization: string,
) {
  return [
    credential.secret,
    credential.publicKey,
    authorization,
    authorization.split(" ")[1],
  ].some(
    (part) =>
      part && (value === part || (part.length >= 8 && value.includes(part))),
  );
}

export type ProbeProfile = {
  kind: ProfileSettings["kind"];
  endpoint: string;
  protocol?: "langgraph" | "dify" | "session-http";
  assistantId?: string;
};

export async function probeEvaluationTarget(
  profile: ProbeProfile,
  credential: ProfileSecret | null,
  config: Config,
  expected: { name?: string; remoteProjectId?: string } = {},
): Promise<{ code: CheckCode; target?: Target }> {
  const signal = AbortSignal.timeout(8000);
  try {
    const base = allowedEvaluationEndpoint(
      profile.endpoint,
      config,
      profile.kind,
    );
    if (profile.kind === "application" && profile.protocol === "langgraph") {
      const id = profile.assistantId;
      if (!id) return { code: "evaluation_identity_mismatch" };
      if (credential && reflectsCredential(id, credential, credential.secret))
        return { code: "evaluation_protocol_mismatch" };
      const info = await requestEvaluationJson(
        new URL(base + "/assistants/" + encodeURIComponent(id)),
        undefined,
        signal,
        { apiKey: credential?.secret },
      );
      if (!isPlainObject(info) || typeof info.graph_id !== "string" || !info.graph_id.trim())
        return { code: "evaluation_protocol_mismatch" };
      if (info.assistant_id !== id) return { code: "evaluation_identity_mismatch" };
      const name = (typeof info.name === "string" && info.name.trim()) || info.graph_id.trim();
      if (name.length > 80 || (credential && reflectsCredential(name, credential, credential.secret)))
        return { code: "evaluation_protocol_mismatch" };
      if (expected.name !== undefined && expected.name !== name)
        return { code: "evaluation_identity_mismatch" };
      return { code: "langgraph_identity_verified", target: { name, assistantId: id } };
    }
    if (!credential) return { code: "evaluation_credentials_required" };
    if (profile.kind === "application") {
      const authorization = "Bearer " + credential.secret;
      const info = await requestEvaluationJson(
        new URL(base + "/info"),
        authorization,
        signal,
      );
      if (
        !isPlainObject(info) ||
        !["chat", "advanced-chat", "advanced_chat"].includes(String(info.mode))
      )
        return { code: "evaluation_protocol_mismatch" };
      const name = typeof info.name === "string" ? info.name.trim() : "";
      if (!name || (expected.name !== undefined && name !== expected.name))
        return { code: "evaluation_identity_mismatch" };
      if (
        name.length > 80 ||
        reflectsCredential(name, credential, authorization)
      )
        return { code: "evaluation_protocol_mismatch" };
      return {
        code: "dify_identity_verified",
        target: { name, mode: info.mode === "chat" ? "chat" : "chatflow" },
      };
    }
    const authorization =
      "Basic " +
      Buffer.from(credential.publicKey + ":" + credential.secret).toString(
        "base64",
      );
    const publicOnly = langfusePublicOnly(base, config);
    const projects = await requestEvaluationJson(
      new URL(base + "/api/public/projects"),
      authorization,
      signal,
      { publicOnly },
    );
    if (!isPlainObject(projects) || !Array.isArray(projects.data))
      return { code: "evaluation_protocol_mismatch" };
    if (expected.remoteProjectId === undefined && projects.data.length > 1)
      return { code: "evaluation_project_ambiguous" };
    const project: unknown = projects.data[0];
    if (
      projects.data.length !== 1 ||
      !isPlainObject(project) ||
      typeof project.id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,200}$/u.test(project.id) ||
      (expected.remoteProjectId !== undefined &&
        expected.remoteProjectId !== project.id)
    )
      return { code: "evaluation_identity_mismatch" };
    const rawName = typeof project.name === "string" ? project.name.trim() : "";
    if (
      reflectsCredential(project.id, credential, authorization) ||
      reflectsCredential(rawName, credential, authorization)
    )
      return { code: "evaluation_protocol_mismatch" };
    const datasets = await requestEvaluationJson(
      new URL(base + "/api/public/datasets?limit=1"),
      authorization,
      signal,
      { publicOnly },
    );
    if (!isPlainObject(datasets) || !Array.isArray(datasets.data))
      return { code: "evaluation_protocol_mismatch" };
    const name = rawName.slice(0, 80);
    return {
      code: "langfuse_read_verified",
      target: {
        name: name || ("Langfuse · " + project.id).slice(0, 80),
        remoteProjectId: project.id,
      },
    };
  } catch (error) {
    if (error instanceof EvaluationHttpError) return { code: error.code };
    if (error instanceof EvaluationProfileError) {
      return {
        code:
          error.code === "evaluation_endpoint_invalid"
            ? "evaluation_endpoint_invalid"
            : "evaluation_endpoint_not_allowed",
      };
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "";
    if (signal.aborted) return { code: "evaluation_check_timeout" };
    if (code === "EVALUATION_ADDRESS_DENIED")
      return { code: "evaluation_endpoint_not_allowed" };
    if (
      code === "EPROTO" ||
      /(CERT|TLS|SSL|SELF_SIGNED|VERIFY_LEAF)/u.test(code)
    )
      return { code: "evaluation_check_tls" };
    return { code: "evaluation_check_unavailable" };
  }
}

export async function checkEvaluationProfile(
  profile: ProfileSettings,
  credential: ProfileSecret | null,
  config: Config,
): Promise<CheckCode> {
  if (profile.kind === "application" && profile.protocol === "session-http") {
    try {
      allowedEvaluationEndpoint(profile.endpoint, config);
    } catch (error) {
      if (
        error instanceof EvaluationProfileError &&
        (error.code === "evaluation_endpoint_invalid" ||
          error.code === "evaluation_endpoint_not_allowed")
      )
        return error.code;
      throw error;
    }
    return profile.identityConfirmed
      ? "manual_identity_confirmed"
      : "manual_identity_required";
  }
  return (
    await probeEvaluationTarget(
      profile,
      credential,
      config,
      profile.kind === "langfuse"
        ? { remoteProjectId: profile.remoteProjectId }
        : { name: profile.name },
    )
  ).code;
}
