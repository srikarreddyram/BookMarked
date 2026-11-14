import { QueryClientProvider } from "@tanstack/react-query";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { Component, lazy, StrictMode, Suspense, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createHashRouter, Outlet, RouterProvider, useRouteError } from "react-router-dom";
import { Toaster } from "sonner";
import { Shell } from "./components/shell";
import { setDb } from "./lib/db";
import { queryClient } from "./lib/hooks";
import { cmd, createDb } from "./lib/platform";
import { getSetting } from "./lib/repo/settings";
import "./styles.css";

import Home from "./pages/Home";
import Book from "./pages/Book";
import SearchPage from "./pages/Search";
import LibraryPage from "./pages/Library";

const Author = lazy(() => import("./pages/Author"));
const Series = lazy(() => import("./pages/Series"));
const Diary = lazy(() => import("./pages/Diary"));
const Lists = lazy(() => import("./pages/Lists"));
const ListDetail = lazy(() => import("./pages/ListDetail"));
const Stats = lazy(() => import("./pages/Stats"));
const Wrapped = lazy(() => import("./pages/Wrapped"));
const Settings = lazy(() => import("./pages/Settings"));
const Subject = lazy(() => import("./pages/Subject"));
const Friends = lazy(() => import("./pages/Friends"));
const Person = lazy(() => import("./pages/Person"));

setDb(createDb());

function RouteError() {
  const err = useRouteError() as Error;
  return (
    <div className="py-20">
      <div className="label mb-3">Something went wrong</div>
      <p className="display text-[28px]">This page couldn’t be shown.</p>
      <pre className="selectable mt-4 whitespace-pre-wrap text-[12px] text-muted">{err?.message ?? String(err)}</pre>
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error)
      return (
        <div className="p-10">
          <div className="label mb-3">Bookmarked hit an error</div>
          <pre className="selectable whitespace-pre-wrap text-[12px] text-muted">{this.state.error.message}</pre>
        </div>
      );
    return this.props.children;
  }
}

function Layout() {
  useEffect(() => {
    getSetting<"dark" | "light">("theme", "dark").then((t) => (document.documentElement.dataset.theme = t)).catch(() => {});
    requestAnimationFrame(() => cmd("report_ready").catch(() => {}));
    import("./lib/social")
      .then((m) => {
        m.onLibraryChanged(() => queryClient.invalidateQueries());
        return m.startSyncLoop();
      })
      .catch(() => {});
  }, []);
  return (
    <Shell>
      <Suspense fallback={<div className="py-20 text-[13px] text-faint">Loading…</div>}>
        <Outlet />
      </Suspense>
    </Shell>
  );
}

const router = createHashRouter([
  {
    element: <Layout />,
    errorElement: (
      <Shell>
        <RouteError />
      </Shell>
    ),
    children: [
      { path: "/", element: <Home /> },
      { path: "/search", element: <SearchPage /> },
      { path: "/library", element: <LibraryPage /> },
      { path: "/book/:id", element: <Book /> },
      { path: "/author/:id", element: <Author /> },
      { path: "/series/:id", element: <Series /> },
      { path: "/subject/:id", element: <Subject /> },
      { path: "/diary", element: <Diary /> },
      { path: "/lists", element: <Lists /> },
      { path: "/lists/:id", element: <ListDetail /> },
      { path: "/stats", element: <Stats /> },
      { path: "/wrapped/:year", element: <Wrapped /> },
      { path: "/settings", element: <Settings /> },
      { path: "/friends", element: <Friends /> },
      { path: "/people/:username", element: <Person /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Boundary>
      <QueryClientProvider client={queryClient}>
        <TooltipPrimitive.Provider>
          <RouterProvider router={router} />
          <Toaster
            position="bottom-right"
            toastOptions={{
              style: {
                background: "var(--bg-elev-2)",
                color: "var(--text-soft)",
                border: "1px solid var(--line)",
                borderRadius: 3,
                fontSize: 13,
                fontFamily: "var(--font-sans)",
              },
            }}
          />
        </TooltipPrimitive.Provider>
      </QueryClientProvider>
    </Boundary>
  </StrictMode>,
);
