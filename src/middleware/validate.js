import { HttpError } from "../utils/helpers.js";

export const validate =
  (schema, source = "body") =>
  (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      const details = result.error.issues.map((i) => ({
        field: i.path.join("."),
        message: i.message,
      }));
      return next(new HttpError(400, details[0]?.message || "Validation failed", details));
    }
    req[source] = result.data;
    next();
  };
