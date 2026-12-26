import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

export interface AuthClaims {
  sub: string;
  role: "player" | "admin";
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthClaims;
    }
  }
}

export function verifyAuthToken(
  token: string,
  secret: string
): AuthClaims | null {
  try {
    const decoded = jwt.verify(token, secret);
    if (
      typeof decoded === "string" ||
      typeof decoded.sub !== "string" ||
      (decoded.role !== "player" && decoded.role !== "admin")
    ) {
      return null;
    }
    return { sub: decoded.sub, role: decoded.role };
  } catch {
    return null;
  }
}

export function authenticate(secret: string, requiredRole?: AuthClaims["role"]) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const match = request.header("authorization")?.match(/^Bearer (.+)$/);
    const claims = match ? verifyAuthToken(match[1], secret) : null;
    if (!claims || (requiredRole && claims.role !== requiredRole)) {
      response.status(401).json({
        error: claims ? "invalid_authentication" : "authentication_required"
      });
      return;
    }
    request.auth = claims;
    next();
  };
}
