import { createFileRoute } from "@tanstack/react-router";
import { HelpCenter } from "@/help/help-center";

export const Route = createFileRoute("/help")({ component: HelpCenter });
