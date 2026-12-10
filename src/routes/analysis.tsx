import { Alert, Stack, Title } from "@mantine/core";
import { IconChartLine } from "@tabler/icons-react";
import { createFileRoute } from "@tanstack/react-router";

function AnalysisPage() {
  return (
    <Stack p="lg" maw={720}>
      <Title order={2}>Analysis</Title>
      <Alert icon={<IconChartLine />} variant="light" title="Coming in milestone M4">
        The analysis board will show Stockfish's best lines (1–5 at once), an evaluation bar and arrows, and
        let you explore your own variations.
      </Alert>
    </Stack>
  );
}

export const Route = createFileRoute("/analysis")({ component: AnalysisPage });
