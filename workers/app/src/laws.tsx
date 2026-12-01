/** 法律ページ(/laws、/laws/:id)。担当: サブエージェントA */
import type { Hono } from "hono";
import type { Env } from "./db";

export function registerLawRoutes(_app: Hono<{ Bindings: Env }>): void {
  // 未実装
}
