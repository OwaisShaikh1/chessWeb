import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

export interface AuthClaims {
  sub: string;
  role: "player" | "admin";
  tournamentId?: string;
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
    if (
      decoded.role === "player" &&
      (typeof decoded.tournamentId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          decoded.tournamentId
        ))
    ) {
      return null;
    }
    return {
      sub: decoded.sub,
      role: decoded.role,
      ...(typeof decoded.tournamentId === "string"
        ? { tournamentId: decoded.tournamentId }
        : {})
    };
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
