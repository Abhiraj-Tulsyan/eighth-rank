import { Button, Group, Modal, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { useReplaceAnalysis } from "./openInAnalysis";

interface Question {
  title: string;
  text: string;
  /** The button that goes on with it. */
  yes: string;
  act(): void;
}

/** Asks before moves are thrown away. The focus is on Cancel: Enter keeps them. */
function QuestionDialog(props: { opened: boolean; close(): void; question: Question | null }) {
  const { opened, close, question } = props;
  return (
    <Modal opened={opened} onClose={close} title={question?.title} centered size="xs">
      <Text size="sm">{question?.text}</Text>
      <Group justify="flex-end" mt="md">
        <Button variant="default" data-autofocus onClick={close}>
          Cancel
        </Button>
        <Button
          color="red"
          onClick={() => {
            close();
            question?.act();
          }}
        >
          {question?.yes}
        </Button>
      </Group>
    </Modal>
  );
}

/** The questions of a page itself. */
export function useQuestion() {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  return {
    ask(next: Question) {
      setQuestion(next);
      setOpen(true);
    },
    dialog: <QuestionDialog opened={open} close={() => setOpen(false)} question={question} />,
  };
}

const keepAnalysis = () => useReplaceAnalysis.setState({ go: null });

/**
 * The question of `replaceAnalysis`, once in each app. It stands after the pages and has the page shown
 * as its key: it begins with that page, so its window comes after the page's own and is on top of them,
 * also for Android's Back (back.ts), and another page takes it away.
 */
export function ReplaceAnalysisQuestion() {
  const go = useReplaceAnalysis((s) => s.go);
  useEffect(() => keepAnalysis, []);
  return (
    <QuestionDialog
      opened={go !== null}
      close={keepAnalysis}
      question={{
        title: "Replace your analysis?",
        text: "This removes all the moves on the Analysis board.",
        yes: "Replace",
        act: () => go?.(),
      }}
    />
  );
}
