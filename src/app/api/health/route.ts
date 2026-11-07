import { health } from "@/server/services/health";

// GET /api/health: database reachability for load balancers and uptime monitors (src/server/services/health.ts).
export const GET = health;
