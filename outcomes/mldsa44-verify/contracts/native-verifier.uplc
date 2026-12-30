-- native-verifier: the ML-DSA-44 verifier that a script could be if Plutus had
-- CIP-0206's builtin verifyMlDsaSignature. No Cardano network has it: this
-- runs in the uplc of ../plutus/ and nowhere else.
--
-- λpk. λmsg. λsig. bool, on three Data arguments B pk, B msg and B sig, as the
-- on-chain verifier of ../../plutus-ml-dsa-44 takes them: the raw 1,312-byte
-- key and 2,420-byte signature of FIPS 204, and the message. So the same
-- contracts take either.
--
-- The builtin wants the CIP's objects, so each gets its header first:
--   01 0001 01   version 1, ML-DSA-44, a public key
--   01 0001 02   version 1, ML-DSA-44, a signature
-- For a key or a signature of another length the builtin fails.
(program 1.1.0
  (lam pk (lam msg (lam sig
    [(builtin verifyMlDsaSignature)
      [(builtin appendByteString) (con bytestring #01000101) [(builtin unBData) pk]]
      [(builtin unBData) msg]
      [(builtin appendByteString) (con bytestring #01000102) [(builtin unBData) sig]]]))))
