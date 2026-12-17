"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { startDemoMetrics } from "../lib/demo-metrics";

export function DemoMetrics() {
  const path = usePathname();
  const previous = useRef<string | null>(null);
  useEffect(() => {
    // The original document referrer stays unchanged across Next.js client transitions.
    const internal = previous.current !== null && previous.current !== path;
    previous.current = path;
    return startDemoMetrics(window, path, internal);
  }, [path]);
  return null;
}
