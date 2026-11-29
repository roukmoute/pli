import { afterEach, expect, it, vi } from "vitest";
import { ecouterCompte } from "./evenements";

function transport() {
  function nouvelleSource() {
    return Object.assign(new EventTarget(), {
      close: vi.fn(),
      onerror: undefined as (() => void) | undefined,
    });
  }
  const sources: ReturnType<typeof nouvelleSource>[] = [];
  const canal = {
    onmessage: undefined as ((e: MessageEvent) => void) | undefined,
    postMessage: vi.fn(),
    close: vi.fn(),
  };
  const verrou = vi.fn(
    (_nom: string, _options: unknown, action: () => Promise<void>) => action(),
  );
  vi.stubGlobal("navigator", { locks: { request: verrou } });
  vi.stubGlobal(
    "BroadcastChannel",
    new Proxy(Object, { construct: () => canal }),
  );
  vi.stubGlobal(
    "EventSource",
    new Proxy(Object, {
      construct: () => {
        const source = nouvelleSource();
        sources.push(source);
        return source;
      },
    }),
  );
  const recevoir = vi.fn(),
    horsLigne = vi.fn();
  const arreter = ecouterCompte(3, recevoir, horsLigne);
  return { sources, canal, verrou, recevoir, horsLigne, arreter };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reprend avec 500 puis 1000 ms de délai et réinitialise le délai après une révision valide", async () => {
  vi.useFakeTimers();
  const { sources, canal, verrou, recevoir, horsLigne, arreter } = transport();
  try {
    const premier = sources[0];
    premier.dispatchEvent(new Event("open"));
    expect(recevoir.mock.calls).toEqual([[]]);
    expect(horsLigne.mock.calls).toEqual([[false]]);
    expect(canal.postMessage).toHaveBeenLastCalledWith({
      compte: 3,
      horsLigne: false,
    });
    premier.onerror?.();
    expect(premier.close).toHaveBeenCalledOnce();
    expect(horsLigne).toHaveBeenLastCalledWith(true);
    expect(canal.postMessage).toHaveBeenLastCalledWith({
      compte: 3,
      horsLigne: true,
    });
    premier.dispatchEvent(new Event("open"));
    premier.dispatchEvent(
      new MessageEvent("revision", { data: '{"compte":3,"revision":1}' }),
    );
    premier.onerror?.();
    expect(recevoir).toHaveBeenCalledTimes(1);
    expect(horsLigne).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(sources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    sources[1].onerror?.();
    await vi.advanceTimersByTimeAsync(999);
    expect(sources).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    sources[2].dispatchEvent(
      new MessageEvent("revision", { data: '{"compte":3,"revision":7}' }),
    );
    expect(recevoir).toHaveBeenLastCalledWith(7);
    sources[2].onerror?.();
    await vi.advanceTimersByTimeAsync(500);
    expect(sources).toHaveLength(4);
    sources[3].onerror?.();
  } finally {
    arreter();
  }
  await expect(verrou.mock.results[0].value).resolves.toBeUndefined();
  await vi.advanceTimersByTimeAsync(30000);
  expect(sources).toHaveLength(4);
});

it("relaie uniquement l’état de son compte et libère le verrou pendant la mise en veille de la page", async () => {
  const { sources, canal, verrou, recevoir, horsLigne, arreter } = transport();
  try {
    for (const data of [
      null,
      { compte: 1, horsLigne: false },
      { compte: 3 },
      { compte: 3, horsLigne: "non" },
    ]) {
      canal.onmessage?.(new MessageEvent("message", { data }));
    }
    expect(recevoir).not.toHaveBeenCalled();
    expect(horsLigne).not.toHaveBeenCalled();
    canal.onmessage?.(
      new MessageEvent("message", { data: { compte: 3, horsLigne: true } }),
    );
    expect(horsLigne.mock.calls).toEqual([[true]]);
    expect(recevoir).not.toHaveBeenCalled();
    canal.onmessage?.(
      new MessageEvent("message", { data: { compte: 3, horsLigne: false } }),
    );
    expect(horsLigne.mock.calls).toEqual([[true], [false]]);
    expect(recevoir.mock.calls).toEqual([[]]);
    window.dispatchEvent(new Event("offline"));
    expect(horsLigne).toHaveBeenLastCalledWith(true);
    window.dispatchEvent(new Event("online"));
    expect(recevoir.mock.calls).toEqual([[], []]);
    window.dispatchEvent(new Event("pageshow"));
    expect(verrou).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("pagehide"));
    await verrou.mock.results[0].value;
    expect(sources[0].close).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pageshow"));
    expect(verrou).toHaveBeenCalledTimes(2);
    expect(sources).toHaveLength(2);
  } finally {
    arreter();
  }
  await verrou.mock.results[1].value;
  expect(sources[1].close).toHaveBeenCalledOnce();
  expect(canal.close).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("pageshow"));
  expect(recevoir).toHaveBeenCalledTimes(2);
  expect(sources).toHaveLength(2);
});
