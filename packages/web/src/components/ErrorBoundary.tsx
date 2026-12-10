import { Component, type ErrorInfo, type ReactNode } from "react";

interface State {
  readonly error: Error | null;
}

/**
 * Last line of defence: a render error anywhere below (bad data from a feed, a bug in a sheet) shows a
 * recoverable screen instead of unmounting the whole app to a blank window.
 */
export class ErrorBoundary extends Component<{ readonly children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[ui] render error", error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <main className="gate-screen">
        <div className="gate-card" role="alert">
          <h1>Something went wrong on this screen</h1>
          <p>{this.state.error.message || "An unexpected error occurred."}</p>
          <p>Your conversations and runs are saved on the server.</p>
          <button type="button" className="btn btn--primary" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Reload the app
          </button>
        </div>
      </main>
    );
  }
}
