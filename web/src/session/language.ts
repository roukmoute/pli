import { connexionEn } from "../i18n/en";
import { connexionFr } from "../i18n/fr";

export const labels = {
  fr: connexionFr,
  en: connexionEn,
};

export type Language = keyof typeof labels;
export type Labels = typeof labels.fr;
