import { ThunderScreen } from "@/components/ui/thunder-loader";

/** Route-level loading state shown while a page streams in (spec 6 shell). */
export default function AppLoading() {
  return <ThunderScreen label="Charging up…" />;
}
