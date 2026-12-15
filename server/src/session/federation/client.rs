//! Le client OpenID Connect : découverte du fournisseur, adresse d’autorisation avec PKCE,
//! échange du code et vérification du jeton d’identité. La bibliothèque `openidconnect`
//! vérifie la signature, l’émetteur, l’audience, l’échéance et le nonce du jeton.
use std::{future::Future, pin::Pin};

use openidconnect::{
    AsyncHttpClient, AuthenticationFlow, AuthorizationCode, ClientId, ClientSecret, CsrfToken,
    EndpointMaybeSet, EndpointNotSet, EndpointSet, HttpRequest, HttpResponse, IssuerUrl, Nonce,
    PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, RequestTokenError, Scope, TokenResponse,
    core::{
        CoreClient, CoreJwsSigningAlgorithm as Signature, CoreProviderMetadata, CoreResponseType,
    },
};
use tokio_rustls::TlsConnector;

use super::stockage::{Identite, Reglage};
use crate::Error;

/// Signatures acceptées pour un jeton d’identité : asymétriques seulement.
const SIGNATURES: [Signature; 9] = [
    Signature::RsaSsaPkcs1V15Sha256,
    Signature::RsaSsaPkcs1V15Sha384,
    Signature::RsaSsaPkcs1V15Sha512,
    Signature::RsaSsaPssSha256,
    Signature::RsaSsaPssSha384,
    Signature::RsaSsaPssSha512,
    Signature::EcdsaP256Sha256,
    Signature::EcdsaP384Sha384,
    Signature::EdDsa,
];

type Client = CoreClient<
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointMaybeSet,
    EndpointMaybeSet,
>;

/// Pourquoi le fournisseur n’a pas donné d’identité.
#[derive(Debug, PartialEq)]
pub(crate) enum Echec {
    /// Le fournisseur ne répond pas, ou sa découverte est illisible.
    Injoignable,
    /// Le code, le vérificateur PKCE ou le jeton d’identité ne conviennent pas.
    Refus,
}

/// Un appel HTTP qui n’a pas abouti.
#[derive(Debug)]
pub(crate) struct Injoignable;

impl std::fmt::Display for Injoignable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Fournisseur d’identité injoignable.")
    }
}

impl std::error::Error for Injoignable {}

/// Les appels HTTP vers le fournisseur : `https`, ou `http` vers le bouclage des tests. Aucune
/// redirection n’est suivie.
pub(crate) struct Http {
    tls: TlsConnector,
    local: bool,
}

/// L’adresse où envoyer le navigateur, et ce qu’il faut garder pour vérifier son retour.
pub(super) struct Autorisation {
    pub url: String,
    pub state: String,
    pub nonce: String,
    pub verificateur: String,
}

impl Http {
    pub(crate) fn new(local: bool) -> Result<Self, Error> {
        Ok(Self::avec_tls(
            mail_send::smtp::tls::build_tls_connector(false)?,
            local,
        ))
    }

    pub(super) fn avec_tls(tls: TlsConnector, local: bool) -> Self {
        Self { tls, local }
    }

    async fn appeler(&self, requete: HttpRequest) -> Result<HttpResponse, Injoignable> {
        let reponse = crate::infomaniak_api::envoyer(&self.tls, requete, self.local)
            .await
            .map_err(|_| Injoignable)?;
        Ok(reponse.map(|corps| corps.to_vec()))
    }

    /// Le document de découverte de l’émetteur et ses clés de signature. L’émetteur annoncé
    /// doit être exactement celui qui est réglé.
    pub(crate) async fn decouvrir(&self, emetteur: &str) -> Result<CoreProviderMetadata, Echec> {
        let url = IssuerUrl::new(emetteur.to_owned()).map_err(|_| Echec::Injoignable)?;
        CoreProviderMetadata::discover_async(url, self)
            .await
            .map_err(|_| Echec::Injoignable)
    }

    /// Échange le code contre un jeton d’identité, avec le vérificateur PKCE de la tentative,
    /// et vérifie ce jeton avec le nonce de la même tentative.
    pub(super) async fn identifier(
        &self,
        metadonnees: CoreProviderMetadata,
        reglage: &Reglage,
        code: String,
        (verificateur, nonce): (String, String),
    ) -> Result<Identite, Echec> {
        let client = client(metadonnees, reglage)?;
        let reponse = client
            .exchange_code(AuthorizationCode::new(code))
            .map_err(|_| Echec::Refus)?
            .set_pkce_verifier(PkceCodeVerifier::new(verificateur))
            .request_async(self)
            .await
            .map_err(|erreur| match erreur {
                RequestTokenError::Request(_) => Echec::Injoignable,
                _ => Echec::Refus,
            })?;
        let jeton = reponse.id_token().ok_or(Echec::Refus)?;
        let verification = client.id_token_verifier().set_allowed_algs(SIGNATURES);
        let revendications = jeton
            .claims(&verification, &Nonce::new(nonce))
            .map_err(|_| Echec::Refus)?;
        Ok(Identite {
            emetteur: revendications.issuer().to_string(),
            sujet: revendications.subject().to_string(),
            courriel: revendications.email().map(|c| c.to_string()),
        })
    }
}

impl<'c> AsyncHttpClient<'c> for Http {
    type Error = Injoignable;
    type Future = Pin<Box<dyn Future<Output = Result<HttpResponse, Injoignable>> + Send + 'c>>;

    fn call(&'c self, requete: HttpRequest) -> Self::Future {
        Box::pin(self.appeler(requete))
    }
}

fn client(metadonnees: CoreProviderMetadata, reglage: &Reglage) -> Result<Client, Echec> {
    let retour = RedirectUrl::new(reglage.retour.clone()).map_err(|_| Echec::Refus)?;
    Ok(CoreClient::from_provider_metadata(
        metadonnees,
        ClientId::new(reglage.client.clone()),
        Some(ClientSecret::new(reglage.secret.clone())),
    )
    .set_redirect_uri(retour))
}

/// L’adresse d’autorisation, avec un `state`, un nonce et un défi PKCE S256 neufs.
pub(super) fn autoriser(
    metadonnees: CoreProviderMetadata,
    reglage: &Reglage,
) -> Result<Autorisation, Echec> {
    let client = client(metadonnees, reglage)?;
    let (defi, verificateur) = PkceCodeChallenge::new_random_sha256();
    let (url, state, nonce) = client
        .authorize_url(
            AuthenticationFlow::<CoreResponseType>::AuthorizationCode,
            CsrfToken::new_random,
            Nonce::new_random,
        )
        .add_scope(Scope::new("email".into()))
        .set_pkce_challenge(defi)
        .url();
    Ok(Autorisation {
        url: url.into(),
        state: state.into_secret(),
        nonce: nonce.secret().clone(),
        verificateur: verificateur.into_secret(),
    })
}

#[cfg(test)]
mod tests {
    use tokio::{io::AsyncReadExt, net::TcpListener};

    use super::*;

    /// Un fournisseur dont la plateforme ne reconnaît pas le certificat : le client de
    /// production refuse la poignée de main, et aucune requête ne lui parvient.
    #[tokio::test]
    async fn refuse_un_fournisseur_au_certificat_inconnu() {
        let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = ecoute.local_addr().unwrap().port();
        let tls = crate::test_support::tls_acceptor();
        let fournisseur = tokio::spawn(async move {
            let (flux, _) = ecoute.accept().await.unwrap();
            let mut flux = tls.accept(flux).await.ok()?;
            let mut debut = [0; 16];
            let lu = flux.read(&mut debut).await.ok()?;
            Some(debut[..lu].to_vec())
        });
        let client = Http::new(false).unwrap();
        let decouverte = client.decouvrir(&format!("https://localhost:{port}")).await;
        assert!(matches!(decouverte, Err(Echec::Injoignable)));
        assert_eq!(fournisseur.await.unwrap(), None);
    }
}
