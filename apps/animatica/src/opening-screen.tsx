import { Button } from "@slotbench/ui/button";
import mark from "./brand/mark-small.svg";

export type OpeningErrorKind = "no-scene" | "unreadable";

export function OpeningScreen({
  kind,
  onRetry,
}: {
  readonly kind: OpeningErrorKind;
  readonly onRetry?: () => void;
}) {
  return (
    <div className="opening-shell">
      <header className="top-bar">
        <div className="brand">
          <img src={mark} width="24" height="24" alt="" />
          <span>Animatica</span>
        </div>
      </header>
      <main className="opening-body" aria-label="Scene">
        <section className="opening-card">
          {kind === "no-scene" ? (
            <>
              <h2>No scene is open</h2>
              <p>Start Animatica with a game folder to open its scene.</p>
            </>
          ) : (
            <>
              <h2 className="opening-warning">Couldn’t read this scene</h2>
              <p>
                Check the game&apos;s scene file, then try opening it again.
              </p>
              {onRetry ? (
                <Button
                  className="opening-action"
                  variant="primary"
                  type="button"
                  onClick={onRetry}
                >
                  Try again
                </Button>
              ) : null}
            </>
          )}
        </section>
      </main>
    </div>
  );
}
