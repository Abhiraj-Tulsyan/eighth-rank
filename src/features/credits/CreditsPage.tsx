import { Accordion, Alert, Paper, ScrollArea, Stack, Table, Text, Title } from "@mantine/core";
import { useEffect, useState } from "react";
import { ExternalLink } from "@/app/ExternalLink";
import classes from "./CreditsPage.module.css";
import { CREDIT_GROUPS, type Credit } from "./credits";

/** [name, version, licence], as scripts/credits-libraries.mjs writes them. */
type Library = [string, string, string];
interface Libraries {
  rust: Library[];
  javascript: Library[];
}

export function CreditEntry({ credit }: { credit: Credit }) {
  return (
    <li className={classes.entry} data-testid="credit">
      <Text size="sm" fw={600}>
        {credit.name}
      </Text>
      <Text size="sm" c="dimmed">
        {credit.usedFor}
      </Text>
      <Text size="sm" component="div">
        Source: <ExternalLink url={credit.source.url}>{credit.source.label}</ExternalLink>
      </Text>
      <Text size="sm" component="div" data-testid="credit-licence">
        Licence:{" "}
        {credit.licence.url ? (
          <ExternalLink url={credit.licence.url}>{credit.licence.name}</ExternalLink>
        ) : (
          credit.licence.name
        )}
      </Text>
      {credit.note && (
        <Text size="xs" c="dimmed" mt={2}>
          {credit.note}
        </Text>
      )}
    </li>
  );
}

function LibraryTable({ label, rows }: { label: string; rows: Library[] }) {
  return (
    <Table striped withTableBorder fz="xs" aria-label={label} className={classes.libraries}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Name</Table.Th>
          <Table.Th>Version</Table.Th>
          <Table.Th>Licence</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map(([name, version, licence]) => (
          <Table.Tr key={`${name} ${version}`}>
            <Table.Td>{name}</Table.Td>
            <Table.Td>{version}</Table.Td>
            <Table.Td>{licence}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/** Every library the app is built from, loaded when the list is opened. */
function AllLibraries() {
  const [open, setOpen] = useState<string | null>(null);
  const [libraries, setLibraries] = useState<Libraries | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open === null || libraries) return;
    let cancelled = false;
    import("./libraries.json").then(
      (m) => !cancelled && setLibraries(m.default as unknown as Libraries),
      (err: unknown) => !cancelled && setError(String((err as Error).message ?? err)),
    );
    return () => {
      cancelled = true;
    };
  }, [open, libraries]);
  return (
    <Accordion variant="contained" value={open} onChange={setOpen}>
      <Accordion.Item value="libraries">
        <Accordion.Control data-testid="credits-libraries">All open-source libraries</Accordion.Control>
        <Accordion.Panel>
          <Text size="sm" c="dimmed" mb="sm">
            Every library 8th Rank is built from, with its version and the licence it states: the Rust crates
            of the app (on any of Linux, Windows and macOS) and the JavaScript packages of its window.
          </Text>
          {error && <Alert color="red">The list could not be loaded: {error}</Alert>}
          {libraries && (
            <Stack gap="md">
              <Title order={5}>Rust ({libraries.rust.length})</Title>
              <LibraryTable label="Rust crates" rows={libraries.rust} />
              <Title order={5}>JavaScript ({libraries.javascript.length})</Title>
              <LibraryTable label="JavaScript packages" rows={libraries.javascript} />
            </Stack>
          )}
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

/**
 * Credits: everything 8th Rank is built from or ships that others made, with
 * what it is used for, where it comes from and its licence. Opened from the
 * status bar.
 */
export function CreditsPage() {
  return (
    <ScrollArea h="100%">
      <Stack p="lg" gap="lg" maw={760}>
        <Title order={2}>Credits</Title>
        <Text size="sm">
          8th Rank is free software under the GNU General Public License, version 3 or later. It is built on
          the work of many others. Here is each piece it uses, what for, where it comes from and its licence.
        </Text>
        {CREDIT_GROUPS.map((group) => (
          <Paper withBorder p="md" key={group.title}>
            <Title order={4} mb={group.about ? 2 : "sm"}>
              {group.title}
            </Title>
            {group.about && (
              <Text size="sm" c="dimmed" mb="sm">
                {group.about}
              </Text>
            )}
            <ul className={classes.list} aria-label={group.title}>
              {group.credits.map((credit) => (
                <CreditEntry key={credit.name} credit={credit} />
              ))}
            </ul>
          </Paper>
        ))}
        <AllLibraries />
      </Stack>
    </ScrollArea>
  );
}
