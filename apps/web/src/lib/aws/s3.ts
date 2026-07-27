import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Optional AWS S3 object-storage backend (deliberately server-only — never
 * import this from a "use client" component). Branding logo/background
 * uploads (`/api/settings/branding/*`) use this when configured and fall
 * back to the pre-existing Supabase Storage "branding" bucket otherwise, so
 * enabling it is additive: unset `AWS_S3_BUCKET`/`AWS_REGION` and the app
 * behaves exactly as before.
 */
export interface S3Config {
  bucket: string;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** S3-compatible custom endpoint (e.g. Cloudflare R2, MinIO). Leave unset for real AWS S3. */
  endpoint?: string;
  forcePathStyle?: boolean;
  /** CloudFront/custom-domain prefix to serve objects from instead of the raw bucket URL. */
  publicBaseUrl?: string;
}

/**
 * Reads S3 config from the environment. Returns `null` when S3 isn't
 * configured — `AWS_S3_BUCKET` and `AWS_REGION` are the minimum required;
 * callers should treat `null` as "use the existing storage backend
 * instead", not as an error.
 */
export function getS3ConfigFromEnv(): S3Config | null {
  const bucket = process.env.AWS_S3_BUCKET?.trim();
  const region = process.env.AWS_REGION?.trim();
  if (!bucket || !region) return null;

  return {
    bucket,
    region,
    accessKeyId: process.env.AWS_ACCESS_KEY_ID?.trim() || undefined,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY?.trim() || undefined,
    endpoint: process.env.AWS_S3_ENDPOINT?.trim() || undefined,
    forcePathStyle: process.env.AWS_S3_FORCE_PATH_STYLE === "true",
    publicBaseUrl: process.env.AWS_S3_PUBLIC_URL?.trim() || undefined,
  };
}

interface CachedClient {
  key: string;
  client: S3Client;
}

let cached: CachedClient | null = null;

function getClient(config: S3Config): S3Client {
  const cacheKey = `${config.region}:${config.endpoint ?? ""}:${config.accessKeyId ?? "default-credential-chain"}`;
  if (cached?.key === cacheKey) return cached.client;

  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    // Falls back to the SDK's default provider chain (IAM role, env vars,
    // shared credentials file) when explicit keys aren't set — the
    // recommended approach when running on AWS compute (ECS/EC2/Lambda)
    // rather than baking long-lived keys into the environment.
    credentials:
      config.accessKeyId && config.secretAccessKey
        ? { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }
        : undefined,
  });
  cached = { key: cacheKey, client };
  return client;
}

/** Public URL for an object, honoring a CloudFront/custom-domain override or an S3-compatible endpoint. */
export function buildS3PublicUrl(config: S3Config, key: string): string {
  if (config.publicBaseUrl) {
    return `${config.publicBaseUrl.replace(/\/+$/, "")}/${key}`;
  }
  if (config.endpoint) {
    const base = config.endpoint.replace(/\/+$/, "");
    return config.forcePathStyle ? `${base}/${config.bucket}/${key}` : `${base}/${key}`;
  }
  return `https://${config.bucket}.s3.${config.region}.amazonaws.com/${key}`;
}

/** Uploads an object and returns its public URL (see {@link buildS3PublicUrl}). */
export async function uploadObjectToS3(
  config: S3Config,
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<string> {
  const client = getClient(config);
  await client.send(
    new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: body, ContentType: contentType }),
  );
  return buildS3PublicUrl(config, key);
}

/**
 * Best-effort delete — mirrors the existing Supabase Storage branding
 * routes' stance ("leave the object, it's cheap and harmless"); callers
 * should not fail a request over this erroring.
 */
export async function deleteObjectFromS3(config: S3Config, key: string): Promise<void> {
  const client = getClient(config);
  await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
}

/** Time-limited signed URL for a private object (parallels Supabase Storage's `createSignedUrl`). */
export async function getSignedS3Url(config: S3Config, key: string, expiresInSeconds = 3600): Promise<string> {
  const client = getClient(config);
  return getSignedUrl(client, new GetObjectCommand({ Bucket: config.bucket, Key: key }), {
    expiresIn: expiresInSeconds,
  });
}

/**
 * Connectivity check for `/api/ready` and Settings → System Health —
 * confirms the bucket is actually reachable with the configured
 * credentials, not just that the env vars are present.
 */
export async function checkS3Connectivity(config: S3Config): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = getClient(config);
    await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "S3 connectivity check failed." };
  }
}
