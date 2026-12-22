import { HttpError } from "../utils/helpers.js";

export const notFound = (req, res) =>
  res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });

// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  // messages we wrote ourselves (HttpError) are safe to show; unknown crashes stay generic
  const safe = err instanceof HttpError || status < 500;
  res.status(status).json({
    message: safe ? err.message : "Something went wrong on the server",
    details: err.details,
  });
};
