const REQUIRED_SECRETS = ["JWT_SECRET", "SESSION_SECRET"] as const;
type SecretName = (typeof REQUIRED_SECRETS)[number];

// The development default applies only outside production.
export const requireSecret = (
  name: SecretName,
  developmentDefault: string
): string => {
  const value = process.env[name];
  if (value) return value;
  if (process.env.NODE_ENV === "production") {
    throw new Error(`${name} must be set in production`);
  }
  return developmentDefault;
};

// Called at start-up so that a missing setting is reported immediately.
export const assertRequiredSecrets = (): void => {
  if (process.env.NODE_ENV !== "production") return;
  const missing = REQUIRED_SECRETS.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing required settings: ${missing.join(", ")}`);
  }
};
