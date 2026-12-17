import { request } from "./api";

/** Formation au tri : la boîte l’a-t-elle terminée ? */
export const formation = {
  async lire(): Promise<{ terminee: boolean }> {
    return (await request("/training")).json();
  },
  async terminer(): Promise<void> {
    await request("/training", "POST");
  },
};
export type AccesFormation = typeof formation;
