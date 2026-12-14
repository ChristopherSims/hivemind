import React from "react";

type Props = {
  label?: string;
  name?: string;
  children: React.ReactNode;
};

type State = {
  hasError: boolean;
  message: string;
};

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = {hasError: false, message: ""};

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    const title = this.props.name ?? this.props.label;
    return (
      <section className="error-boundary empty" role="alert" aria-label={title ?? "Workspace error"}>
        <h2>{title ? `${title} encountered an error.` : "Something went wrong."}</h2>
        <p className="muted">{this.state.message || "Unexpected rendering failure."}</p>
        <button type="button" onClick={() => this.setState({hasError: false, message: ""})}>
          Retry view
        </button>
      </section>
    );
  }
}
