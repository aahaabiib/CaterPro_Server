import { Router } from "express";
import sharp from "sharp";
import { col } from "../config/db.js";

import {
  verifyJWT,
} from "../middleware/auth.js";

import {
  HttpError,
  asyncHandler,
} from "../utils/helpers.js";

const router = Router();

// ==========================================
// 1. Image Validation and Compression
// ==========================================

export async function prepareImage(value) {
  const match =
    typeof value === "string" &&
    /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      value
    );

  if (!match) {
    throw new HttpError(
      400,
      "Choose a JPEG, PNG or WebP image."
    );
  }

  // Convert Base64 to Buffer

  const bytes = Buffer.from(match[2], "base64");

  // Compressed image size validation

  if (bytes.length > 1400000) {
    throw new HttpError(
      413,
      "Compressed image is too large."
    );
  }

  try {
    const image = sharp(bytes, {
      limitInputPixels: 20000000,
      failOn: "warning",
    });

    const metadata = await image.metadata();

    // Validate actual image format

    if (
      metadata.format !== match[1] ||
      (metadata.pages || 1) > 1
    ) {
      throw new Error("Invalid image");
    }

    // Resize and convert to WebP

    return await image
      .rotate()
      .resize(1600, 1600, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({
        quality: 86,
      })
      .toBuffer();

  } catch {
    throw new HttpError(
      400,
      "Invalid or unsupported image."
    );
  }
}

// ==========================================
// 2. Upload Image to ImgBB
// ==========================================

export async function sendImage(bytes, key) {
  const form = new FormData();

  form.append(
    "image",
    new Blob([bytes], {
      type: "image/webp",
    }),
    "caterpro.webp"
  );

  try {
    const response = await fetch(
      "https://api.imgbb.com/1/upload?key=" +
        encodeURIComponent(key),
      {
        method: "POST",

        body: form,

        signal: AbortSignal.timeout(25000),

        redirect: "error",
      }
    );

    const result = await response.json();

    if (
      !response.ok ||
      !result.success ||
      !result.data?.url
    ) {
      throw new Error("ImgBB upload failed");
    }

    const url = new URL(result.data.url);

    // Validate returned image URL

    if (
      url.protocol !== "https:" ||
      url.hostname !== "i.ibb.co"
    ) {
      throw new Error("Unexpected image URL");
    }

    return url.href;

  } catch (error) {
    if (error.name === "TimeoutError") {
      throw new HttpError(
        504,
        "Image upload timed out. Please retry."
      );
    }

    throw new HttpError(
      502,
      "ImgBB upload failed. Check the server API key."
    );
  }
}

// ==========================================
// 3. Image Upload Route
// ==========================================

router.post(
  "/",

  verifyJWT,

  asyncHandler(async (req, res) => {
    const apiKey =
      process.env.IMGBB_API_KEY?.trim();

    // Check API Key

    if (!apiKey) {
      throw new HttpError(
        503,
        "Image uploads are not configured."
      );
    }

    // ==========================================
    // Upload Rate Limiting
    // ==========================================

    const now = Date.now();

    const limit =
      req.user.role === "customer" ? 6 : 80;

    const record = await col(
      "imageLimits"
    ).findOneAndUpdate(
      {
        _id:
          req.user.id +
          ":" +
          Math.floor(now / 60000),
      },

      {
        $inc: {
          count: 1,
        },

        $setOnInsert: {
          expiresAt: new Date(now + 120000),
        },
      },

      {
        upsert: true,
        returnDocument: "after",
      }
    );

    if (record.count > limit) {
      throw new HttpError(
        429,
        "Too many uploads. Please wait a minute."
      );
    }

    // ==========================================
    // Process Image
    // ==========================================

    const bytes = await prepareImage(
      req.body?.image
    );

    // ==========================================
    // Upload to ImgBB
    // ==========================================

    const imageUrl = await sendImage(
      bytes,
      apiKey
    );

    console.log("Image uploaded successfully");

    // ==========================================
    // Send Response
    // ==========================================

    res.status(200).json({
      success: true,

      message: "Image uploaded successfully",

      url: imageUrl,
    });
  })
);

export default router;