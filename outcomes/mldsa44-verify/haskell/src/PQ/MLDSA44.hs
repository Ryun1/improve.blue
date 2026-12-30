-- | ML-DSA-44 signature verification (FIPS 204, pure, with an empty context), by the C library in
-- @..\/c@. Not audited, and no Cardano network has a builtin that calls it: see README.md.
--
-- Both functions keep two outcomes apart, as CIP-0206 asks of a builtin:
--
-- * @Right False@: the key and the signature are well formed, and the signature is not valid. The
--   builtin returns false.
-- * @Left _@: one of them is malformed. The builtin fails the evaluation.
module PQ.MLDSA44
  ( Malformed (..)
  , verifyRaw
  , verifyMlDsaSignature
  ) where

import Control.Monad (when)
import Data.Bits (shiftL, (.|.))
import Data.ByteString (ByteString)
import qualified Data.ByteString as B
import Data.ByteString.Unsafe (unsafeUseAsCString, unsafeUseAsCStringLen)
import Data.Word (Word16, Word8)
import Foreign.C.Types (CChar, CInt (..), CSize (..))
import Foreign.Ptr (Ptr)
import System.IO.Unsafe (unsafeDupablePerformIO)

-- | Why a key or a signature is malformed. If more than one reason holds, the first in this order
-- of checks is given: 'TooShort', 'BadVersion', 'UnsupportedAlgorithm' and 'WrongKind' for the key's
-- header, the same for the signature's, 'AlgorithmMismatch', then 'BadLength'.
data Malformed
  = -- | An object shorter than its header of four bytes.
    TooShort
  | -- | The version is not 1.
    BadVersion
  | -- | The identifier is not one of ML-DSA's (1, 2 and 3), or both objects are ML-DSA-65 or both
    -- ML-DSA-87, which this package does not have.
    UnsupportedAlgorithm
  | -- | Not a public key where one belongs, or not a signature.
    WrongKind
  | -- | The key and the signature are of two different ML-DSA parameter sets.
    AlgorithmMismatch
  | -- | A key that is not 1,312 bytes or a signature that is not 2,420, its header not counted.
    BadLength
  deriving (Eq, Show)

-- | Reads pk[0..1312), msg[0..msglen) and sig[0..2420) and writes to none of them. 1 is valid, 0 is
-- not. It cannot fail or call back, so the call is unsafe; no garbage collection starts while it
-- runs, which takes longer for a longer message.
foreign import ccall unsafe "mldsa44_verify.h pq_mldsa44_verify"
  c_verify :: Ptr CChar -> Ptr CChar -> CSize -> Ptr CChar -> IO CInt

-- | @verifyRaw key message signature@, with the key (1,312 bytes) and the signature (2,420 bytes) as
-- FIPS 204 encodes them. Any other length is 'BadLength'. The message has any length.
verifyRaw :: ByteString -> ByteString -> ByteString -> Either Malformed Bool
verifyRaw key message signature = do
  when (B.length key /= 1312 || B.length signature /= 2420) $ Left BadLength
  -- The C function has no effect on its caller, so running it twice does no harm. ($!): the work is
  -- done when the Either is evaluated, not later, when its Bool is.
  pure $! unsafeDupablePerformIO $
    unsafeUseAsCString key $ \pk ->
      unsafeUseAsCStringLen message $ \(msg, len) ->
        unsafeUseAsCString signature $ \sig ->
          (== 1) <$> c_verify pk msg (fromIntegral len) sig

-- | @verifyMlDsaSignature key message signature@, with the key and the signature as CIP-0206's
-- objects: version (1), identifier (two bytes, big endian; ML-DSA-44 is 1), kind (1 for a public
-- key, 2 for a signature), then the bytes 'verifyRaw' takes.
verifyMlDsaSignature :: ByteString -> ByteString -> ByteString -> Either Malformed Bool
verifyMlDsaSignature key message signature = do
  keyAlgorithm <- header 1 key
  signatureAlgorithm <- header 2 signature
  when (keyAlgorithm /= signatureAlgorithm) $ Left AlgorithmMismatch
  when (keyAlgorithm /= 1) $ Left UnsupportedAlgorithm
  verifyRaw (B.drop 4 key) message (B.drop 4 signature)

-- | Checks the header of an object of this kind and gives its identifier, which is ML-DSA's.
header :: Word8 -> ByteString -> Either Malformed Word16
header kind object = do
  when (B.length object < 4) $ Left TooShort
  when (B.index object 0 /= 1) $ Left BadVersion
  let algorithm = fromIntegral (B.index object 1) `shiftL` 8 .|. fromIntegral (B.index object 2)
  when (algorithm < 1 || algorithm > 3) $ Left UnsupportedAlgorithm
  when (B.index object 3 /= kind) $ Left WrongKind
  pure algorithm
