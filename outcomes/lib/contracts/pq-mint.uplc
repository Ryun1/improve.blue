-- pq-mint: a minting policy for one post-quantum key, a Plutus V3 script of
-- one argument, the ScriptContext. It holds VERIFY_HASH, the 28-byte hash of
-- account-verify, and KEY_HASH, the 32-byte blake2b_256 of the key, and
-- leaves the signature check to account-verify: it mints or burns only in a
-- transaction that also withdraws from account-verify with that key. Every
-- case not listed here fails.
--
-- ctx = Constr _ [txInfo, redeemer, scriptInfo, ...]:
--   1. scriptInfo has tag 0 (minting);
--   2. in txInfo's field 9 (the redeemer map) there is an entry whose key is
--      Constr 2 [Constr 1 [B VERIFY_HASH]] (rewarding account-verify), and
--      its value is a list whose head is B pk;
--   3. unit iff blake2b_256(pk) = KEY_HASH.
(program 1.1.0
  (lam ctx
    [(lam rewardingPk
      (case [(builtin unConstrData) ctx] (lam _ctxTag (lam cf
        (case cf (lam txInfo (lam cf1
          (case cf1 (lam _redeemer (lam cf2
            (case cf2 (lam scriptInfo (lam _cf3
              (case [(builtin unConstrData) scriptInfo] (lam tag (lam _sif
                (case tag
                  -- 0 minting
                  (case
                    [(builtin equalsByteString)
                      (con bytestring #{{KEY_HASH}})
                      [(builtin blake2b_256) [rewardingPk txInfo]]]
                    (error)
                    (con unit ())))))))))))))))))))
     -- The pk of the redeemer that withdraws from account-verify: the head of
     -- the list that is the value of its entry in the redeemer map.
     (lam txInfo
       (case [(builtin unConstrData) txInfo] (lam _infoTag (lam tf
         (case [(force (builtin dropList)) (con integer 9) tf] (lam redeemers (lam _
           (case
             [(builtin unListData)
               [[(lam s [s s])
                 (lam self (lam entries
                   (case entries (lam entry (lam rest
                     (case entry (lam key (lam value
                       (case [(builtin equalsData) key (con data (Constr 2 [Constr 1 [B #{{VERIFY_HASH}}]]))]
                         [[self self] rest]
                         value)))))))))]
                [(builtin unMapData) redeemers]]]
             (lam pkD (lam _ [(builtin unBData) pkD]))))))))))]))
