import { createContext, useContext, useMemo, useState } from "react";
import { createRootRoute, Outlet } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Transport } from "@connectrpc/connect";
import { AppShell } from "@/components/shell/AppShell";
import { getConfig } from "@/services/config";
import { createMillTransport } from "@/services/mill/transport";
import { createMillClient } from "@/services/mill/client";
import { MillWatchContext, useMillWatch } from "@/services/mill/watch";
import { createSkiftTransport } from "@/services/skift/transport";
import { createClient } from "@connectrpc/connect";
import { EventService } from "@/gen/skift/v1/service_pb";
import { createSkiftWatch, gateTransport, SkiftWatchContext, useSkiftWatch } from "@/services/skift/watch";

// The one place mill's and skift's transports are built for the running
// app: not a module singleton, because the base URLs come from
// /config.json (services/config.ts), read once before main.tsx renders.
export interface Transports {
  mill: Transport;
  skift: Transport;
}
export const TransportContext = createContext<Transports | undefined>(undefined);

export function useTransports(): Transports {
  const transports = useContext(TransportContext);
  if (!transports) throw new Error("useTransports must be used within RootComponent");
  return transports;
}

function RootComponent() {
  const [queryClient] = useState(() => new QueryClient());
  // skift's stream opens on the bare transport; every read goes through
  // the gated one, which holds it until the stream has its position.
  const [{ transports, skiftWatch }] = useState(() => {
    const config = getConfig();
    const skift = createSkiftTransport(config.services.skift);
    const skiftWatch = createSkiftWatch({ client: createClient(EventService, skift), queryClient });
    return {
      skiftWatch,
      transports: {
        mill: createMillTransport(config.services.mill),
        skift: gateTransport(skift, skiftWatch.opened),
      } satisfies Transports,
    };
  });
  useSkiftWatch(skiftWatch);
  const millClient = useMemo(() => createMillClient(transports.mill), [transports.mill]);
  const watchState = useMillWatch(millClient, queryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <TransportContext.Provider value={transports}>
        <SkiftWatchContext.Provider value={skiftWatch}>
          <MillWatchContext.Provider value={watchState}>
            <AppShell>
              <Outlet />
            </AppShell>
          </MillWatchContext.Provider>
        </SkiftWatchContext.Provider>
      </TransportContext.Provider>
    </QueryClientProvider>
  );
}

export const Route = createRootRoute({
  component: RootComponent,
});
