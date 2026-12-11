import { createFileRoute } from "@tanstack/react-router";
import { LearnPage } from "@/features/learn/LearnPage";

export const Route = createFileRoute("/learn/vision")({ component: () => <LearnPage section="vision" /> });
