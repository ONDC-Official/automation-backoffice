import { Request, Response, NextFunction } from "express";
import { logInfo, logError } from "../config/winstonConfig";
import { verifyToken } from "../utils/jwt";
import User from "../models/User";

// Middleware for token validation. Attaches the decoded payload to req.user.
const validateToken = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  logInfo({ message: `Entering Token Validation Middleware` });
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    logInfo({ message: `Exiting Token Validation Middleware` });
    res
      .status(401)
      .json({ message: "Unauthorized: Token is missing or invalid." });
    return;
  }

  const token = authHeader.split(" ")[1];

  try {
    const decoded = verifyToken(token);
    (req as any).user = decoded;
    logInfo({ message: `Exiting Token Validation Middleware` });
    next();
  } catch (error) {
    logError({ message: "Token validation error", error });
    res.status(403).json({ message: "Forbidden: Invalid or expired token." });
  }
};

// Requires the authenticated user to be an admin.
export const requireAdmin = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const user = (req as any).user;
  if (!user || user.role !== "admin") {
    res.status(403).json({ message: "Forbidden: Admin access required." });
    return;
  }
  next();
};

// Like requireAdmin, but reads the role from the database. A token keeps the
// role it was issued with until it expires.
export const requireCurrentAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const user = await User.findById((req as any).user?.id).select("role").lean();
    if (user?.role !== "admin") {
      res.status(403).json({ message: "Forbidden: Admin access required." });
      return;
    }
    next();
  } catch (error) {
    logError({ message: "Error checking the user's role", error });
    res.status(500).json({ message: "An error occurred." });
  }
};

export default validateToken;
