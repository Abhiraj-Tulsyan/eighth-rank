import {
  Alert,
  Badge,
  Button,
  Code,
  Group,
  Paper,
  ScrollArea,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";
import { useAppStore } from "@/app/appStore";
import type { EngineOption } from "@/engine/engineService";
import { engineStatusLabel, useEngineStore } from "@/engine/engineStore";
import classes from "./EnginesPage.module.css";

function describeOption(o: EngineOption): { type: string; value: string } {
  switch (o.type) {
    case "spin":
      return {
        type: "number",
        value: `${o.default}${o.min !== null && o.max !== null ? ` (${o.min}–${o.max})` : ""}`,
      };
    case "check":
      return { type: "on/off", value: o.default ? "on" : "off" };
    case "combo":
      return { type: "choice", value: `${o.default} of ${o.choices.join(", ")}` };
    case "string":
      return { type: "text", value: o.default === "" ? "(empty)" : o.default };
    case "button":
      return { type: "action", value: "" };
  }
}

const ARROWS = { toEngine: "→", fromEngine: "←", stderr: "!" } as const;

export function EnginesPage() {
  const engines = useAppStore((s) => s.engines);
  const { status, log } = useEngineStore();
  const info = status.kind === "ready" ? status.info : null;
  const running = engines.find((e) => e.isBundled) ?? engines[0];

  return (
    <ScrollArea h="100%">
      <Stack p="lg" gap="lg" maw={960}>
        <Title order={2}>Engines</Title>

        <Paper withBorder p="md">
          <Group justify="space-between" mb="sm">
            <Title order={4}>Registered engines</Title>
            {running && (
              <Button
                size="xs"
                variant="default"
                leftSection={<IconRefresh size={14} />}
                onClick={() => void useEngineStore.getState().start(running.id, running.name)}
              >
                Restart
              </Button>
            )}
          </Group>
          <Table>
            <Table.Tbody>
              {engines.map((e) => (
                <Table.Tr key={e.id}>
                  <Table.Td fw={600}>{e.name}</Table.Td>
                  <Table.Td>
                    {e.isBundled ? <Badge variant="light">bundled</Badge> : <Code>{e.path}</Code>}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="sm" mt="sm" data-testid="engines-status">
            {engineStatusLabel(status)}
          </Text>
          <Text size="xs" c="dimmed" mt={4}>
            Adding your own engines (any UCI engine) arrives in a later version.
          </Text>
        </Paper>

        {status.kind === "error" && (
          <Alert color="red" title="The engine is not running">
            {status.message}
          </Alert>
        )}

        {info && (
          <Paper withBorder p="md">
            <Title order={4}>{info.name}</Title>
            <Text size="sm" c="dimmed" mb="sm">
              by {info.author}
            </Text>
            <Table striped aria-label="Engine options">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Option</Table.Th>
                  <Table.Th>Type</Table.Th>
                  <Table.Th>Default</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {info.options.map((o) => {
                  const d = describeOption(o);
                  return (
                    <Table.Tr key={o.name}>
                      <Table.Td>{o.name}</Table.Td>
                      <Table.Td>{d.type}</Table.Td>
                      <Table.Td>{d.value}</Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Paper>
        )}

        <Paper withBorder p="md">
          <Title order={4} mb="xs">
            Engine log
          </Title>
          <ScrollArea h={240} type="auto">
            <pre className={classes.log} data-testid="engine-log">
              {log.map((e) => `${ARROWS[e.direction]} ${e.line}`).join("\n")}
            </pre>
          </ScrollArea>
        </Paper>
      </Stack>
    </ScrollArea>
  );
}
