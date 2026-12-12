/** Message d’une requête d’administration qui a échoué. */
export function messageErreur(cause: unknown) {
  return cause instanceof Error
    ? cause.message
    : "Le serveur est indisponible.";
}
