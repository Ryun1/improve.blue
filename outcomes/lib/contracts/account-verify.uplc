-- account-verify: the stake script of a post-quantum account. Applied to
-- the record verifier f (f pkData msgData sigData returns a bool), it is a
-- Plutus V3 script of one argument, the ScriptContext. Every case not
-- listed here fails.
--
-- ctx = Constr _ [txInfo, redeemer, scriptInfo, ...]; by scriptInfo's tag:
--   2 (rewarding, a withdrawal): the redeemer is a list of exactly two
--     items [pkD, sigD]; msg = blake2b_256(serialiseData(listData(fields
--     0-8 ++ fields 12-15 of txInfo))), which leaves out the redeemers (9),
--     the datums (10) and the transaction id (11); unit iff
--     f pkD (bData msg) sigD is True.
--   3 (certifying): scriptInfo = Constr 3 [index, cert]; unit iff cert's
--     constructor tag is 0 (stake registration).
-- Destructuring uses `case` on pairs, lists, integers and bools: a list
-- with one branch fails when empty, an integer fails when it has no branch.
(program 1.1.0
  (lam f (lam ctx
    (case [(builtin unConstrData) ctx] (lam _ctxTag (lam cf
      (case cf (lam txInfo (lam cf1
        (case cf1 (lam redeemer (lam cf2
          (case cf2 (lam scriptInfo (lam _cf3
            (case [(builtin unConstrData) scriptInfo] (lam tag (lam sif
              (case tag
                -- 0 minting, 1 spending
                (error)
                (error)
                -- 2 rewarding
                (case [(builtin unListData) redeemer] (lam pkD (lam r1
                  (case r1 (lam sigD (lam r2
                    (case r2
                      (lam _ (lam _ (error)))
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
                          [(lam cons
                            (case
                              [f pkD
                                [(builtin bData)
                                  [(builtin blake2b_256)
                                    [(builtin serialiseData)
                                      [(builtin listData)
                                        [cons a0 [cons a1 [cons a2 [cons a3 [cons a4 [cons a5 [cons a6 [cons a7 [cons a8
                                          [(force (builtin dropList)) (con integer 3) t9]]]]]]]]]]]]]]
                                sigD]
                              (error)
                              (con unit ())))
                           (force (builtin mkCons))]
                        )))))))))))))))))))))))))))))))))))))
                -- 3 certifying
                (case sif (lam _index (lam sif1
                  (case sif1 (lam cert (lam _
                    (case [(builtin unConstrData) cert] (lam certTag (lam _
                      (case certTag (con unit ())))))))))))
  )))))))))))))))))))
