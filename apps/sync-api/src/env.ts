function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(`Environment variable ${name} must be set`);
  }
  return value;
}

const syncToken = required("SYNC_TOKEN");
if (syncToken.length < 16) {
  throw new Error("SYNC_TOKEN must be at least 16 characters");
}

export const env = {
  databaseUrl: required("DATABASE_URL"),
  syncToken,
  port: Number(process.env.PORT ?? 8199),
  host: process.env.HOST ?? "0.0.0.0",
  corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
} as const;
