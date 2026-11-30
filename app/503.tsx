"use client";

interface Props {
  status: number;
  data?: { message?: string };
}

export default function NotReady({ data }: Props) {
  return <main id="not-ready">{data?.message ?? "Forgesight is not ready yet."}</main>;
}
