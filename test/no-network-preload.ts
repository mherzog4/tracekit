const blocked = (async () => {
  throw new Error("network disabled for default TraceKit reports");
}) as typeof fetch;

globalThis.fetch = blocked;
