// The full-page "Loading…" shown while a page waits for the user or its data (the screen's height minus the top bar)
export function LoadingScreen() {
  return (
    <main className="grid min-h-[calc(100dvh-3.5rem)] place-items-center">
      <p className="text-ink/70">Loading…</p>
    </main>
  );
}
