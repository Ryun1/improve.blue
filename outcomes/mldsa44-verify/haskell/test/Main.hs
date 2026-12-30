-- | Every vector of CIP-0206 against "PQ.MLDSA44", and what the vectors leave out. Run by
-- @cabal test@, whose working directory is the package's.
--
-- MLDSA44_REQUIRE_NATIVE=1 fails the run if this machine does not take its native path.
module Main (main) where

import Control.Exception (ErrorCall, evaluate, try)
import Control.Monad (forM_, unless, when)
import Data.Bits (shiftL, xor, (.|.))
import qualified Data.ByteString as B
import Data.ByteString (ByteString)
import Data.ByteString.Unsafe (unsafeUseAsCString)
import Data.Char (digitToInt, isDigit, isHexDigit, isSpace)
import Foreign.C.Types (CChar, CInt (..), CSize (..))
import Foreign.Ptr (Ptr)
import PQ.MLDSA44
import System.Environment (lookupEnv)
import System.Exit (exitFailure)
import Text.ParserCombinators.ReadP

-- The vectors' file ---------------------------------------------------------------------------

data Json = Str String | Num Int | Bool Bool | Arr [Json] | Obj [(String, Json)]
  deriving (Show)

-- | As much of JSON as the file has. Anything else, an escape in a string included, is no parse.
json :: ReadP Json
json =
  skipSpaces
    *> choice
      [ Str <$> string'
      , Num . read <$> munch1 isDigit
      , Bool True <$ string "true"
      , Bool False <$ string "false"
      , Arr <$> list '[' json ']'
      , Obj <$> list '{' ((,) <$> (skipSpaces *> string') <*> (token ':' *> json)) '}'
      ]
    <* munch isSpace
 where
  string' = char '"' *> munch (`notElem` "\"\\") <* char '"'
  token c = skipSpaces *> char c
  list open item close = between (token open) (token close) (item `sepBy` token ',')

(!) :: Json -> String -> Json
Obj fields ! name | Just value <- lookup name fields = value
value ! name = error ("no " ++ name ++ " in " ++ take 200 (show value))

text :: Json -> String
text (Str s) = s
text value = error ("not a string: " ++ take 200 (show value))

items :: Json -> [Json]
items (Arr values) = values
items value = error ("not a list: " ++ take 200 (show value))

bytes :: Json -> ByteString
bytes = B.pack . go . text
 where
  go (a : b : rest) | isHexDigit a && isHexDigit b = fromIntegral (digitToInt a * 16 + digitToInt b) : go rest
  go [] = []
  go rest = error ("not hex: " ++ take 20 rest)

-- The checks ----------------------------------------------------------------------------------

type Answer = Either Malformed Bool

data Check = Check String Answer Answer -- name, got, wanted

ok :: Check -> Bool
ok (Check _ got want) = got == want

report :: String -> [Check] -> IO ()
report title checks = do
  putStrLn (title ++ ": " ++ show (length (filter ok checks)) ++ " of " ++ show (length checks))
  forM_ checks $ \c@(Check name got want) ->
    unless (ok c) $ putStrLn ("  FAIL " ++ name ++ ": got " ++ show got ++ ", wanted " ++ show want)

-- | What the C library calls its paths (mldsa44_verify.h).
foreign import ccall unsafe "pq_mldsa44_chosen_path" c_chosen_path :: IO CInt

foreign import ccall unsafe "pq_mldsa44_verify_path"
  c_verify_path :: CInt -> Ptr CChar -> Ptr CChar -> CSize -> Ptr CChar -> IO CInt

portable :: ByteString -> ByteString -> ByteString -> IO CInt
portable pk msg sig =
  unsafeUseAsCString pk $ \p -> unsafeUseAsCString msg $ \m -> unsafeUseAsCString sig $ \s ->
    c_verify_path 1 p m (fromIntegral (B.length msg)) s

main :: IO ()
main = do
  file <- B.readFile "../vectors/cip-0206.json"
  let doc = case [d | (d, "") <- readP_to_S json (map (toEnum . fromIntegral) (B.unpack file))] of
        [d] -> d
        parses -> error ("cip-0206.json: " ++ show (length parses) ++ " parses")
      group name = zip [0 :: Int ..] (items (doc ! name))
      label name (i, v) = name ++ "[" ++ show i ++ "] " ++ text (v ! "description")

      -- The object's scheme, by its identifier.
      scheme object = (fromIntegral (B.index object 1) `shiftL` 8 .|. fromIntegral (B.index object 2)) :: Int
      expected v = case v ! "expected" of
        Bool b -> Just b
        Str "failure" -> Nothing
        value -> error ("expected: " ++ show value)
      run v = verifyMlDsaSignature (bytes (v ! "publicKey")) (bytes (v ! "message")) (bytes (v ! "signature"))

      (mlDsa, slhDsa) = (ofBuiltin "verifyMlDsaSignature", ofBuiltin "verifySlhDsaSignature")
      ofBuiltin b = [x | x@(_, v) <- group "verification", text (v ! "builtin") == b]
      answered = [(x, b) | x@(_, v) <- mlDsa, Just b <- [expected v]]
      ours = [y | y@((_, v), _) <- answered, scheme (bytes (v ! "publicKey")) == 1]
      others = [y | y@((_, v), _) <- answered, scheme (bytes (v ! "publicKey")) /= 1]
      failures = [x | x@(_, v) <- mlDsa, expected v == Nothing]

      -- The genuine signature: the first vector.
      genuine = snd (head (group "verification"))
      (key, msg, sig) = (bytes (genuine ! "publicKey"), bytes (genuine ! "message"), bytes (genuine ! "signature"))

      answers = [Check (label "verification" x) (run (snd x)) (Right b) | (x, b) <- ours]
      malformed =
        [ Check (label "verification" x) (run (snd x)) (Left why)
        | (x, why) <- zipExact failures [AlgorithmMismatch, UnsupportedAlgorithm, WrongKind]
        ]
          ++ [ Check (label "rejection" x ++ ", as the key") (verifyMlDsaSignature (bytes (snd x ! "object")) msg sig) (Left why)
             | (x, why) <- zipExact rejections (headers ++ [BadLength, BadLength, TooShort, TooShort])
             ]
          ++ [ Check (label "rejection" x ++ ", as the signature") (verifyMlDsaSignature key msg (bytes (snd x ! "object"))) (Left why)
             | -- Objects 4 and 5 are public keys, so here their kind is wrong before their length is.
             (x, why) <- zipExact rejections (headers ++ [WrongKind, WrongKind, TooShort, TooShort])
             ]
      headers = [BadVersion, UnsupportedAlgorithm, UnsupportedAlgorithm, WrongKind]
      rejections = group "rejection"
      notSupported = [Check (label "verification" x) (run (snd x)) (Left UnsupportedAlgorithm) | (x, _) <- others]

      -- The encoding group: a public key and then a signature for each scheme.
      pairs ((i, k) : (_, s) : rest) = (i, k, s) : pairs rest
      pairs _ = []
      encoding =
        [ Check (label "encoding" (i, k)) (verifyMlDsaSignature (bytes (k ! "object")) (bytes (doc ! "message")) (bytes (s ! "object")))
            (if scheme (bytes (k ! "object")) == 1 then Right True else Left UnsupportedAlgorithm)
        | (i, k, s) <- pairs (group "encoding")
        ]

      -- What the vectors leave out.
      (rawKey, rawSig) = (B.drop 4 key, B.drop 4 sig)
      padded b = B.drop 7 (B.dropEnd 5 (B.concat [B.replicate 7 0xaa, b, B.replicate 5 0x55]))
      set i w b = B.concat [B.take i b, B.singleton w, B.drop (i + 1) b]
      flipAt i b = set i (B.index b i `xor` 1) b
      more =
        [ Check "raw: genuine" (verifyRaw rawKey msg rawSig) (Right True)
        , Check "raw: slices of longer strings" (verifyRaw (padded rawKey) (padded msg) (padded rawSig)) (Right True)
        , Check "raw: message changed" (verifyRaw rawKey (flipAt 0 msg) rawSig) (Right False)
        , Check "raw: message's last byte changed" (verifyRaw rawKey (flipAt 46 msg) rawSig) (Right False)
        , Check "raw: message a byte short" (verifyRaw rawKey (B.init msg) rawSig) (Right False)
        , Check "raw: message a byte long" (verifyRaw rawKey (B.snoc msg 0) rawSig) (Right False)
        , Check "raw: empty message" (verifyRaw rawKey B.empty rawSig) (Right False)
        , Check "raw: message of 100,000 bytes" (verifyRaw rawKey (B.replicate 100000 7) rawSig) (Right False)
        , Check "raw: key changed" (verifyRaw (flipAt 0 rawKey) msg rawSig) (Right False)
        , Check "raw: signature changed" (verifyRaw rawKey msg (flipAt 0 rawSig)) (Right False)
        , Check "raw: signature all zero" (verifyRaw rawKey msg (B.replicate 2420 0)) (Right False)
        , Check "raw: signature all ones" (verifyRaw rawKey msg (B.replicate 2420 0xff)) (Right False)
        , Check "raw: key a byte short" (verifyRaw (B.init rawKey) msg rawSig) (Left BadLength)
        , Check "raw: key a byte long" (verifyRaw (B.snoc rawKey 0) msg rawSig) (Left BadLength)
        , Check "raw: no key" (verifyRaw B.empty msg rawSig) (Left BadLength)
        , Check "raw: signature a byte short" (verifyRaw rawKey msg (B.init rawSig)) (Left BadLength)
        , Check "raw: signature a byte long" (verifyRaw rawKey msg (B.snoc rawSig 0)) (Left BadLength)
        , Check "raw: no signature" (verifyRaw rawKey msg B.empty) (Left BadLength)
        , Check "raw: key with its header" (verifyRaw key msg rawSig) (Left BadLength)
        , Check "object: signature a byte short" (verifyMlDsaSignature key msg (B.init sig)) (Left BadLength)
        , Check "object: signature a byte long" (verifyMlDsaSignature key msg (B.snoc sig 0)) (Left BadLength)
        , Check "object: a header alone as the key" (verifyMlDsaSignature (B.take 4 key) msg sig) (Left BadLength)
        , Check "object: a header alone as the signature" (verifyMlDsaSignature key msg (B.take 4 sig)) (Left BadLength)
        , Check "object: identifier's bytes swapped" (verifyMlDsaSignature (set 1 1 (set 2 0 key)) msg sig) (Left UnsupportedAlgorithm)
        , Check "object: identifier 0x0101" (verifyMlDsaSignature (set 1 1 key) msg sig) (Left UnsupportedAlgorithm)
        , Check "object: identifier of ML-DSA-65 on the key alone" (verifyMlDsaSignature (set 2 2 key) msg sig) (Left AlgorithmMismatch)
        , Check "object: key and signature swapped" (verifyMlDsaSignature sig msg key) (Left WrongKind)
        , Check "object: a bad signature under a malformed key" (verifyMlDsaSignature (B.init key) msg (flipAt 9 sig)) (Left BadLength)
        , Check "object: raw key and signature" (verifyMlDsaSignature rawKey msg rawSig) (Left BadVersion)
        ]

  report "CIP-0206, true or false as expected" answers
  report "CIP-0206, malformed and refused" malformed
  -- Not counted as passed: the CIP wants true or false for these.
  putStrLn ("CIP-0206, not supported (ML-DSA-65 and ML-DSA-87): " ++ show (length notSupported))
  forM_ notSupported $ \(Check name _ _) -> putStrLn ("  not supported: " ++ name)
  report "  each refused as UnsupportedAlgorithm" notSupported
  report "CIP-0206's encoding pairs, ML-DSA-44's accepted and the other three refused" encoding
  putStrLn ("CIP-0206's other builtin, verifySlhDsaSignature: " ++ show (length slhDsa) ++ " not run")
  report "Beyond the vectors" more

  -- The work is done once the Either is evaluated: a message that cannot be computed fails there. If
  -- the Bool were left for later, a builtin's work could escape its budget.
  early <- try (evaluate (verifyRaw rawKey (error "no message") rawSig)) :: IO (Either ErrorCall Answer)
  let strict = either (const True) (const False) early
  putStrLn (if strict then "The signature is checked when the Either is evaluated" else "  FAIL the signature is not checked until the Bool is evaluated")

  -- The portable path, which the library does not take by itself where a native one runs.
  path <- c_chosen_path
  onPortable <-
    sequence
      [ (\answer -> Check (label "verification" x) (Right (answer == 1)) (Right b)) <$> portable (raw "publicKey" v) (bytes (v ! "message")) (raw "signature" v)
      | (x@(_, v), b) <- ours
      ]
  report "The same, on the portable path" onPortable
  putStrLn ("This machine's path: " ++ case path of 1 -> "portable"; 2 -> "x86_64"; 3 -> "aarch64"; _ -> "unknown")
  needNative <- (== Just "1") <$> lookupEnv "MLDSA44_REQUIRE_NATIVE"
  let wrongPath = needNative && path == 1
  when wrongPath $ putStrLn "  FAIL MLDSA44_REQUIRE_NATIVE is set, and the path is portable"

  -- Counted, so that a vector that got lost is a failure too.
  let counts = map length [answers, malformed, notSupported, encoding, onPortable] ++ [length slhDsa]
      wanted = [3, 19, 7, 4, 3, 3]
  when (counts /= wanted) $ putStrLn ("  FAIL the counts are " ++ show counts ++ ", not " ++ show wanted)
  unless (all ok (concat [answers, malformed, notSupported, encoding, more, onPortable]) && counts == wanted && strict && not wrongPath) exitFailure
  putStrLn "all passed"
 where
  raw name v = B.drop 4 (bytes (v ! name))
  zipExact xs ys
    | length xs == length ys = zip xs ys
    | otherwise = error ("the vectors have changed: " ++ show (length xs) ++ " where there were " ++ show (length ys))
