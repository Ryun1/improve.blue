-- context probe: a Plutus V3 script of one argument, the ScriptContext,
-- used only to compare the context the demo's model derives with the one
-- the ledger builds (evaluated through Ogmios, never submitted). It
-- succeeds iff its redeemer is B h with
--   h = blake2b_256(serialiseData(List [scriptInfo, List keys,
--         f0, ..., f8, f10, f12, ..., f15]))
-- where f0..f15 are txInfo's fields and keys are the keys of f9 (the
-- redeemer map) in order. The redeemers themselves (f9's values), the
-- context's redeemer and the transaction id (f11) are left out: each holds
-- or depends on h.
(program 1.1.0
  (lam ctx
    (case [(builtin unConstrData) ctx] (lam _ctxTag (lam cf
      (case cf (lam txInfo (lam cf1
        (case cf1 (lam redeemer (lam cf2
          (case cf2 (lam scriptInfo (lam _cf3
            (case [(builtin unConstrData) txInfo] (lam _infoTag (lam t0
              (case t0 (lam a0 (lam t1
              (case t1 (lam a1 (lam t2
              (case t2 (lam a2 (lam t3
              (case t3 (lam a3 (lam t4
              (case t4 (lam a4 (lam t5
              (case t5 (lam a5 (lam t6
              (case t6 (lam a6 (lam t7
              (case t7 (lam a7 (lam t8
              (case t8 (lam a8 (lam t9
              (case t9 (lam a9 (lam t10
              (case t10 (lam a10 (lam t11
              (case t11 (lam _a11 (lam t12
                [(lam cons
                  (case
                    [(builtin equalsByteString)
                      [(builtin unBData) redeemer]
                      [(builtin blake2b_256)
                        [(builtin serialiseData)
                          [(builtin listData)
                            [cons scriptInfo
                            [cons
                              [(builtin listData)
                                [[(lam s [s s])
                                  (lam self (lam xs
                                    (case xs
                                      (lam p (lam rest [cons (case p (lam k (lam _v k))) [[self self] rest]]))
                                      (con (list data) []))))]
                                 [(builtin unMapData) a9]]]
                            [cons a0 [cons a1 [cons a2 [cons a3 [cons a4 [cons a5 [cons a6 [cons a7 [cons a8
                            [cons a10 t12]]]]]]]]]]]]]]]]
                    (error)
                    (con unit ())))
                 (force (builtin mkCons))]
              )))))))))))))))))))))))))))))))))))))
          ))))))))))))))))
