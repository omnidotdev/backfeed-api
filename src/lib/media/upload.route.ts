/**
 * Feedback attachment upload route.
 *
 * Accepts a single multipart file, validates it against the attachment limits,
 * and writes the bytes to object storage via the shared storage provider. The
 * persisted `attachment` row is created separately through the GraphQL
 * `createAttachment` mutation (so it flows through the authorization plugins),
 * using the metadata returned here.
 */

import { randomUUID } from "node:crypto";

import { extractBearerToken } from "@omnidotdev/providers/graphql";
import { Elysia, status, t } from "elysia";
import { PUBLIC_API_URL, protectRoutes } from "lib/config/env.config";
import { verifyBackfeedAccessToken } from "lib/graphql/plugins/authentication.plugin";
import {
  SESSION_UNAVAILABLE_MESSAGE,
  isTokenRefused,
} from "lib/graphql/sessionErrors";
import describeError from "lib/logging/describeError";
import { imageRefusal, moderateImage } from "lib/moderation/image";
import { storage } from "lib/providers";

import { extensionForMimeType, validateUpload } from "./mediaConfig";
import { generateLqip } from "./transform";

/** One year, in seconds, for immutable content-hashed-ish object caching */
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/**
 * Resolve the uploader's subject (IDP id) from a bearer token, checked the
 * same way as a GraphQL request (audience for a JWT, then userinfo). Returns
 * null when the token is missing or refused.
 * @throws A 503 answer when the token cannot be checked: a 401 would tell the
 * app to end a session that may still be valid
 */
const resolveSubject = async (
  authorization: string | null,
): Promise<string | null> => {
  const token = extractBearerToken(authorization);
  if (!token) return null;

  try {
    return (await verifyBackfeedAccessToken(token)).sub;
  } catch (err) {
    if (isTokenRefused(err)) return null;

    console.error("[Auth] Token check failed:", describeError(err));
    throw status(503, { error: SESSION_UNAVAILABLE_MESSAGE });
  }
};

/**
 * Attachment upload routes.
 */
const attachmentUploadRoutes = new Elysia({ prefix: "/api/attachments" }).post(
  "/upload",
  async ({ request, body, set }) => {
    const subject = await resolveSubject(request.headers.get("authorization"));

    if (!subject && protectRoutes) {
      set.status = 401;
      return { error: "Unauthorized" };
    }

    const { file } = body;
    if (!file) {
      set.status = 400;
      return { error: "No file provided" };
    }

    const validation = validateUpload(file.type, file.size);
    if ("error" in validation) {
      // 415 for type, 413 for size; both surface the same message to the client
      set.status = file.size > 0 ? 415 : 400;
      return { error: validation.error };
    }

    const extension = extensionForMimeType(file.type);
    const storageKey = `feedback/${subject ?? "anonymous"}/${randomUUID()}.${extension}`;

    const buffer = Buffer.from(await file.arrayBuffer());

    // Screen images through See Less before storing. A hard "block" verdict
    // rejects the upload; lesser verdicts are allowed through. Fails open
    if (validation.kind === "image") {
      const refusal = imageRefusal(await moderateImage(buffer, file.type));
      if (refusal) {
        set.status = refusal.status;
        return { code: refusal.code, error: refusal.error };
      }
    }

    // Derive a blur-up placeholder for images: a tiny blurred derivative,
    // inlined as base64 and rendered behind the image until its bytes decode.
    // Best-effort; a failure here just means no placeholder, never a rejection.
    let lqip: string | undefined;
    if (validation.kind === "image") {
      try {
        lqip = await generateLqip(buffer);
      } catch (error) {
        console.warn("[Attachments] LQIP generation failed:", error);
      }
    }

    try {
      await storage.upload({
        key: storageKey,
        body: buffer,
        contentType: file.type,
        cacheControl: `public, max-age=${ONE_YEAR_SECONDS}, immutable`,
      });

      // Serve through the API route (which streams the bytes and can emit
      // resized/blur-up derivatives); the stored URL stays stable.
      const base = (PUBLIC_API_URL ?? "").replace(/\/$/, "");
      const url = `${base}/api/attachments/file/${encodeURIComponent(storageKey)}`;

      return {
        url,
        storageKey,
        mimeType: file.type,
        fileSize: file.size,
        kind: validation.kind,
        ...(lqip ? { lqip } : {}),
      };
    } catch (error) {
      console.error("[Attachments] Upload failed:", error);
      set.status = 502;
      return { error: "Failed to store attachment" };
    }
  },
  {
    body: t.Object({
      file: t.File(),
    }),
  },
);

export default attachmentUploadRoutes;
