use orbit_vault::VaultClient;
use soroban_sdk::{testutils::Address as _, token, Address, BytesN, Env};

#[test]
fn packaged_wasm_pays_merchant_and_refunds_remainder() {
    let e = Env::default();
    e.mock_all_auths();
    let owner = Address::generate(&e);
    let agent = Address::generate(&e);
    let merchant = Address::generate(&e);
    let token = e
        .register_stellar_asset_contract_v2(owner.clone())
        .address();
    let wasm = include_bytes!("../../artifacts/orbit_vault.wasm");
    let id = e.register(
        &wasm[..],
        (&owner, &agent, &merchant, &token, &100i128, &200u64),
    );
    let asset = token::StellarAssetClient::new(&e, &token);
    asset.mint(&id, &120);
    let vault = VaultClient::new(&e, &id);
    assert_eq!(
        vault.spend(&merchant, &90, &0, &BytesN::from_array(&e, &[1; 32])),
        90
    );
    assert_eq!(vault.reclaim(), 30);
    assert_eq!(asset.balance(&merchant), 90);
    assert_eq!(asset.balance(&owner), 30);
    assert_eq!(asset.balance(&id), 0);
}
