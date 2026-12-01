import { env } from "../../config/env";
import { minio } from "./clients";

// Mint a signed GET URL — playback/download links handed straight to the app
// (spec D10: long-lived by design on a local server). Same mechanism as the
// app's minio-mint-service, GET side only — segments are POSTed to us, never minted.
// Deterministic: the signing date floors to half-TTL windows, so every mint
// inside one window is byte-identical and the browser cache can hit; the
// remaining validity stays between ttl/2 and ttl.
export function mintGetUrl(
  bucket: string,
  key: string,
  ttlSeconds = env.PRESIGN_GET_TTL_SECONDS,
): Promise<string> {
  const windowMs = ttlSeconds * 500;
  const requestDate = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  return minio.presignedUrl("GET", bucket, key, ttlSeconds, undefined, requestDate);
}

// A download link that names the file the browser saves. The TTL never outlives
// the package it points at.
export function mintDownloadUrl(
  bucket: string,
  key: string,
  filename: string,
  ttlSeconds: number,
): Promise<string> {
  return minio.presignedUrl("GET", bucket, key, Math.max(1, ttlSeconds), {
    "response-content-disposition": `attachment; filename="${filename}"`,
  });
}

// Short window for a playback redirect. The playlist is fetched again for every
// segment, so each redirect mints its own URL and a leaked one dies in minutes.
export const PLAYBACK_REDIRECT_TTL_SECONDS = 300;

export function mintShortGetUrl(bucket: string, key: string): Promise<string> {
  return minio.presignedUrl("GET", bucket, key, PLAYBACK_REDIRECT_TTL_SECONDS);
}

// Direct-upload window for one evidence image. Short by design: the app PUTs
// immediately after create, so a long-lived write URL buys nothing and only
// widens the window in which a leaked URL can overwrite an object.
export const PRESIGN_PUT_TTL_SECONDS = 900;

// Mint a signed PUT URL — the app uploads image bytes straight to MinIO,
// same shape as recording parts. Write side only; never minted for reads.
export function mintPutUrl(bucket: string, key: string): Promise<string> {
  return minio.presignedUrl("PUT", bucket, key, PRESIGN_PUT_TTL_SECONDS);
}
