import { createFileRoute } from "@tanstack/react-router";
import {
  cancelTicketLegacyStaff,
  jsonError,
  requireUserId,
  userSupabaseFromRequest,
} from "@/lib/legacy-operator.server";

export const Route = createFileRoute("/api/legacy/cancel-ticket")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = userSupabaseFromRequest(request);
          if ("error" in auth) return auth.error;
          const userId = await requireUserId(auth.supabase);
          if (!userId) return jsonError("Sesión inválida", 401);

          const body = (await request.json()) as { ticketId?: string };
          const result = await cancelTicketLegacyStaff(
            auth.supabase,
            userId,
            String(body.ticketId ?? ""),
          );
          return Response.json(result);
        } catch (e) {
          return jsonError(e instanceof Error ? e.message : "Error al anular", 500);
        }
      },
    },
  },
});
