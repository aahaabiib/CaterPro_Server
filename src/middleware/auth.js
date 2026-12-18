import { createRemoteJWKSet, jwtVerify } from "jose";
import { col } from "../config/db.js";
import { HttpError, toObjectId } from "../utils/helpers.js";

let jwks;
const getJWKS = () => {
  if (!jwks) {
    const url = process.env.BETTER_AUTH_JWKS_URL;
    if (!url) throw new Error("BETTER_AUTH_JWKS_URL is not set");
    jwks = createRemoteJWKSet(new URL(url), {
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  }
  return jwks;
};

async function findUser(id) {
  const users = col("user");
  const oid = toObjectId(id);
  return (
    (oid && (await users.findOne({ _id: oid }))) ||
    (await users.findOne({ id })) ||
    null
  );
}

/**
 * Verifies the BetterAuth-issued JWT (EdDSA, signed by the Next.js app) against
 * its public JWKS, then loads the user from MongoDB so that the ROLE and the
 * active flag always come from the database and never from the client.
 */
export const verifyJWT = async (req, _res, next) => {
  try {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) throw new HttpError(401, "Authentication required");
    const token = header.slice(7);

    let payload;
    try {
      ({ payload } = await jwtVerify(token, getJWKS()));
    } catch {
      throw new HttpError(401, "Invalid or expired token");
    }

    const userId = payload.id || payload.sub;
    const user = userId && (await findUser(userId));
    if (!user) throw new HttpError(401, "User not found");
    if (user.isActive === false) throw new HttpError(403, "Your account has been deactivated");

    req.user = {
      id: String(user._id),
      name: user.name,
      email: user.email,
      image: user.image,
      role: user.role || "customer",
    };
    next();
  } catch (e) {
    next(e);
  }
};

export const requireRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, "Authentication required"));
    if (!roles.includes(req.user.role)) {
      return next(new HttpError(403, "You do not have permission to perform this action"));
    }
    next();
  };

/** Attaches req.user when a valid token is present, but never blocks. */
export const optionalAuth = (req, res, next) => {
  if (!req.headers.authorization) return next();
  return verifyJWT(req, res, (err) => next(err && err.status === 401 ? undefined : err));
};
