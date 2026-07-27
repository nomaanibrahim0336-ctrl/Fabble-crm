import { afterEach, describe, expect, it } from "vitest";

import { buildS3PublicUrl, getS3ConfigFromEnv } from "./s3";

const ENV_KEYS = [
  "AWS_S3_BUCKET",
  "AWS_REGION",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_S3_ENDPOINT",
  "AWS_S3_FORCE_PATH_STYLE",
  "AWS_S3_PUBLIC_URL",
] as const;

function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

describe("getS3ConfigFromEnv", () => {
  afterEach(clearEnv);

  it("returns null when AWS_S3_BUCKET/AWS_REGION are not set (falls back to Supabase Storage)", () => {
    clearEnv();
    expect(getS3ConfigFromEnv()).toBeNull();
  });

  it("returns null when only one of bucket/region is set", () => {
    clearEnv();
    process.env.AWS_S3_BUCKET = "my-bucket";
    expect(getS3ConfigFromEnv()).toBeNull();
  });

  it("builds a full config from environment variables", () => {
    clearEnv();
    process.env.AWS_S3_BUCKET = "fabble-branding";
    process.env.AWS_REGION = "ap-south-1";
    process.env.AWS_ACCESS_KEY_ID = "AKIA_TEST";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    process.env.AWS_S3_PUBLIC_URL = "https://cdn.example.com/";

    expect(getS3ConfigFromEnv()).toEqual({
      bucket: "fabble-branding",
      region: "ap-south-1",
      accessKeyId: "AKIA_TEST",
      secretAccessKey: "secret",
      endpoint: undefined,
      forcePathStyle: false,
      publicBaseUrl: "https://cdn.example.com/",
    });
  });

  it("omits credentials when unset, so the SDK's default provider chain (IAM role) is used", () => {
    clearEnv();
    process.env.AWS_S3_BUCKET = "fabble-branding";
    process.env.AWS_REGION = "ap-south-1";

    const config = getS3ConfigFromEnv();
    expect(config?.accessKeyId).toBeUndefined();
    expect(config?.secretAccessKey).toBeUndefined();
  });
});

describe("buildS3PublicUrl", () => {
  it("uses the virtual-hosted-style AWS URL by default", () => {
    const url = buildS3PublicUrl({ bucket: "fabble-branding", region: "ap-south-1" }, "logo-123.png");
    expect(url).toBe("https://fabble-branding.s3.ap-south-1.amazonaws.com/logo-123.png");
  });

  it("prefers a configured public base URL (e.g. CloudFront) over the raw bucket URL", () => {
    const url = buildS3PublicUrl(
      { bucket: "fabble-branding", region: "ap-south-1", publicBaseUrl: "https://cdn.example.com/" },
      "logo-123.png",
    );
    expect(url).toBe("https://cdn.example.com/logo-123.png");
  });

  it("uses a path-style URL for an S3-compatible custom endpoint with forcePathStyle", () => {
    const url = buildS3PublicUrl(
      {
        bucket: "fabble-branding",
        region: "auto",
        endpoint: "https://abc123.r2.cloudflarestorage.com",
        forcePathStyle: true,
      },
      "logo-123.png",
    );
    expect(url).toBe("https://abc123.r2.cloudflarestorage.com/fabble-branding/logo-123.png");
  });

  it("uses a bare endpoint URL when forcePathStyle is not set", () => {
    const url = buildS3PublicUrl(
      { bucket: "fabble-branding", region: "auto", endpoint: "https://cdn.example.com" },
      "logo-123.png",
    );
    expect(url).toBe("https://cdn.example.com/logo-123.png");
  });
});
