#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, BytesN, Env,
};

#[contract]
pub struct Vault;

#[contracttype]
#[derive(Clone)]
pub struct Policy {
    pub owner: Address,
    pub agent: Address,
    pub merchant: Address,
    pub token: Address,
    pub cap: i128,
    pub expires: u64,
    pub day: u64,
    pub spent: i128,
    pub nonce: u64,
    pub revoked: bool,
    pub receipt: BytesN<32>,
}

#[contracterror]
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
#[repr(u32)]
pub enum Error {
    Closed = 1,
    Recipient = 2,
    Nonce = 3,
    Amount = 4,
    Cap = 5,
    Expired = 6,
}

fn save(e: &Env, p: &Policy) {
    e.storage().instance().set(&symbol_short!("policy"), p);
}

#[contractimpl]
impl Vault {
    pub fn __constructor(
        e: Env,
        owner: Address,
        agent: Address,
        merchant: Address,
        token: Address,
        cap: i128,
        expires: u64,
    ) {
        let now = e.ledger().timestamp();
        assert!(cap > 0 && expires > now && owner != e.current_contract_address());
        save(
            &e,
            &Policy {
                owner,
                agent,
                merchant,
                token,
                cap,
                expires,
                day: now / 86400,
                spent: 0,
                nonce: 0,
                revoked: false,
                receipt: BytesN::from_array(&e, &[0; 32]),
            },
        );
    }

    pub fn policy(e: Env) -> Policy {
        e.storage()
            .instance()
            .get(&symbol_short!("policy"))
            .unwrap()
    }

    pub fn spend(
        e: Env,
        to: Address,
        amount: i128,
        nonce: u64,
        receipt: BytesN<32>,
    ) -> Result<i128, Error> {
        let mut p = Self::policy(e.clone());
        p.agent.require_auth();
        let now = e.ledger().timestamp();
        if p.revoked {
            return Err(Error::Closed);
        }
        if now >= p.expires {
            return Err(Error::Expired);
        }
        if to != p.merchant {
            return Err(Error::Recipient);
        }
        if nonce != p.nonce {
            return Err(Error::Nonce);
        }
        if amount <= 0 {
            return Err(Error::Amount);
        }
        let day = now / 86400;
        if day != p.day {
            p.day = day;
            p.spent = 0;
        }
        if amount > p.cap - p.spent {
            return Err(Error::Cap);
        }
        p.spent += amount;
        p.nonce += 1;
        p.receipt = receipt;
        save(&e, &p);
        token::TokenClient::new(&e, &p.token).transfer(&e.current_contract_address(), &to, &amount);
        Ok(p.spent)
    }

    pub fn reclaim(e: Env) -> i128 {
        let mut p = Self::policy(e.clone());
        if !p.revoked && e.ledger().timestamp() < p.expires {
            p.owner.require_auth();
        }
        p.revoked = true;
        save(&e, &p);
        let asset = token::TokenClient::new(&e, &p.token);
        let vault = e.current_contract_address();
        let amount = asset.balance(&vault);
        if amount > 0 {
            asset.transfer(&vault, &p.owner, &amount);
        }
        amount
    }
}

#[cfg(test)]
mod test;
