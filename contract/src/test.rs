use super::*;
use soroban_sdk::testutils::{Address as _, Ledger};

struct Fixture {
    e: Env,
    vault: Address,
    owner: Address,
    merchant: Address,
    receipt: BytesN<32>,
}

impl Fixture {
    fn new(balance: i128) -> Self {
        let e = Env::default();
        e.mock_all_auths();
        let owner = Address::generate(&e);
        let merchant = Address::generate(&e);
        let token = e
            .register_stellar_asset_contract_v2(owner.clone())
            .address();
        let vault = e.register(
            Vault,
            (
                &owner,
                &Address::generate(&e),
                &merchant,
                &token,
                &100i128,
                &172800u64,
            ),
        );
        token::StellarAssetClient::new(&e, &token).mint(&vault, &balance);
        let receipt = BytesN::from_array(&e, &[7; 32]);
        Self {
            e,
            vault,
            owner,
            merchant,
            receipt,
        }
    }
    fn client(&self) -> VaultClient<'_> {
        VaultClient::new(&self.e, &self.vault)
    }
    fn balance(&self, who: &Address) -> i128 {
        token::TokenClient::new(&self.e, &self.client().policy().token).balance(who)
    }
}

#[test]
fn exact_cap_rolls_over_without_resetting_nonce() {
    let f = Fixture::new(300);
    let c = f.client();
    assert_eq!(c.spend(&f.merchant, &70, &0, &f.receipt), 70);
    assert_eq!(f.e.auths()[0].0, c.policy().agent);
    assert_eq!(
        c.try_spend(&f.merchant, &31, &1, &f.receipt),
        Err(Ok(Error::Cap))
    );
    assert_eq!(c.spend(&f.merchant, &30, &1, &f.receipt), 100);
    f.e.ledger().set_timestamp(86400);
    assert_eq!(c.spend(&f.merchant, &10, &2, &f.receipt), 10);
    assert_eq!(f.balance(&f.merchant), 110);
    assert_eq!(c.policy().receipt, f.receipt);
}

#[test]
fn rejects_wrong_recipient_nonpositive_and_repeated_nonce() {
    let f = Fixture::new(300);
    let c = f.client();
    assert_eq!(
        c.try_spend(&f.owner, &1, &0, &f.receipt),
        Err(Ok(Error::Recipient))
    );
    for amount in [0, -1] {
        assert_eq!(
            c.try_spend(&f.merchant, &amount, &0, &f.receipt),
            Err(Ok(Error::Amount))
        );
    }
    c.spend(&f.merchant, &1, &0, &f.receipt);
    assert_eq!(
        c.try_spend(&f.merchant, &1, &0, &f.receipt),
        Err(Ok(Error::Nonce))
    );
    assert_eq!(f.balance(&f.vault), 299);
}

#[test]
fn token_failure_rolls_back_policy() {
    let f = Fixture::new(1);
    let c = f.client();
    assert!(c.try_spend(&f.merchant, &2, &0, &f.receipt).is_err());
    assert_eq!(c.policy().nonce, 0);
    assert_eq!(c.policy().spent, 0);
}

#[test]
fn expiry_permits_permissionless_return_to_owner_only() {
    let f = Fixture::new(300);
    f.e.ledger().set_timestamp(172800);
    let c = f.client();
    assert_eq!(
        c.try_spend(&f.merchant, &1, &0, &f.receipt),
        Err(Ok(Error::Expired))
    );
    f.e.mock_auths(&[]);
    assert_eq!(c.reclaim(), 300);
    assert_eq!(f.balance(&f.owner), 300);
    assert_eq!(c.reclaim(), 0);
}

#[test]
fn owner_can_close_early() {
    let f = Fixture::new(300);
    let c = f.client();
    assert_eq!(c.reclaim(), 300);
    assert_eq!(f.e.auths()[0].0, f.owner);
    assert_eq!(
        c.try_spend(&f.merchant, &1, &0, &f.receipt),
        Err(Ok(Error::Closed))
    );
}

#[test]
fn no_unauthorized_spend_or_reclaim() {
    let f = Fixture::new(300);
    f.e.mock_auths(&[]);
    let c = f.client();
    assert!(c.try_spend(&f.merchant, &1, &0, &f.receipt).is_err());
    assert!(c.try_reclaim().is_err());
    assert_eq!(f.balance(&f.vault), 300);
}
