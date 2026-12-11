import { Alert, Button, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { currentModule } from "./capture";
import { useErrorReportStore } from "./errorReportStore";

interface Props {
  children: ReactNode;
  /** Changes when the person goes to another page: the page is drawn again. */
  resetKey: string;
  /** Told when an error was caught (the tests' page breaker stops breaking). */
  onCaught?: () => void;
}

interface State {
  failed: boolean;
  resetKey: string;
}

/**
 * Catches an error that stops a page being drawn: the page shows a calm
 * message instead (the menu stays usable), and a report is offered. Going to
 * another page, or "Try again", draws it again.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.resetKey ? { failed: false, resetKey: props.resetKey } : null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // React's component stack names the components the error happened in.
    const components = (info.componentStack ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 10)
      .join("\n");
    void useErrorReportStore.getState().capture("render", currentModule(), error, components);
    this.props.onCaught?.();
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <Alert
        color="orange"
        icon={<IconAlertTriangle size={18} />}
        title="This page could not be shown"
        data-testid="page-error"
        m="md"
      >
        <Stack gap="sm">
          <Text size="sm">
            Something went wrong while drawing it. Your games and settings are safe. You can try again, or go
            to another page from the menu.
          </Text>
          <div>
            <Button size="xs" variant="light" color="orange" onClick={() => this.setState({ failed: false })}>
              Try again
            </Button>
          </div>
        </Stack>
      </Alert>
    );
  }
}
