{-# LANGUAGE BangPatterns #-}
{-# LANGUAGE LambdaCase #-}
-- Every repetition has to run every op again. GHC must not move one out of the
-- loop, or make one of two. The judge's tests look at it.
{-# OPTIONS_GHC -fno-cse -fno-full-laziness #-}

-- | Judge harness for plutus-v4-value-builtins.
-- Built identically against the pinned upstream plutus-core (.bin/reference)
-- and against candidate/ (.bin/candidate).
--
-- Subcommands, for a WORKLOAD that 'loadWorkload' reads into plain data:
--   harness digest WORKLOAD                 one line per op: "ok <hex>" | "err" | "inv-fail <msg>" | "exc"
--   harness nf     WORKLOAD                 one line per op: "nf <thunks> <funs>" | "nf budget" | "err" | "exc"
--   harness bench  WORKLOAD REPS [BUILTIN]  runs the ops REPS times and prints nothing (0 = load only),
--                                           with other names and amounts each time;
--                                           with BUILTIN, each op of that name twice, to see what they cost
--   harness time   WORKLOAD REPS            as bench; prints the seconds that the ops took
--
-- The ops are a program: one takes the results of earlier ones ('ResultOf'), and the
-- first Values come from unValueData. So all that a candidate's code does in bench
-- and time is an op of the workload, or evaluates the result of one.
--
-- digest and nf go through the ops of every repetition that bench has, as it does.
-- After the first they go through its ops twice more, with every Value that an op
-- takes made from its entries, in one step ('inBulk') and by insertCoin, one entry
-- after another ('byCoins'). They look at those Values too.
module Main (main) where

import qualified Codec.Serialise as CBOR
import Control.DeepSeq (rnf)
import Control.Exception (SomeException, evaluate, try)
import Control.Monad (forM_, when)
import Data.Bits (xor)
import Data.ByteString (ByteString)
import qualified Data.ByteString as BS
import qualified Data.ByteString.Lazy as BSL
import Data.Hashable (hash)
import Data.Foldable (foldlM, for_, toList)
import Data.List (foldl')
import Data.Map.Strict (Map)
import qualified Data.Map.Strict as Map
import qualified Data.Vector.Mutable as MVector
import Data.Word (Word64)
import GHC.Clock (getMonotonicTime)
import Numeric (showHex)
import System.Environment (getArgs)
import System.Exit (exitFailure)
import System.IO (hPutStrLn, stderr)
import System.Mem (performMajorGC)

import HeapWalk (unevaluated)
import qualified PlutusCore.Arrays as Arrays
import PlutusCore.Builtin (BuiltinResult (..))
import PlutusCore.Data (Data)
import qualified PlutusCore.Flat as Flat
import qualified PlutusCore.Value as Value
import Workload (Entries, Op (..), Operand (..), loadWorkload, opName)

-- | A Value from its entries, by PlutusCore.Value's own constructor for a map.
inBulk :: Entries -> Value.Value
inBulk = Value.pack . keyed . Map.map (keyed . Map.map amount)
  where
    keyed = Map.mapKeysMonotonic $ \b -> case Value.k b of
      Just !name -> name
      Nothing -> error "key over 32 bytes"
    amount i = case Value.quantity i of
      Just !q -> q
      Nothing -> error "amount outside 128 bits"

-- | The same Value by insertCoin.
byCoins :: Entries -> Value.Value
byCoins es = case foldlM insert Value.empty [(c, t, q) | (c, ts) <- Map.toAscList es, (t, q) <- Map.toAscList ts] of
  BuiltinSuccess v -> v
  BuiltinSuccessWithLogs _ v -> v
  BuiltinFailure _ _ -> error "insertCoin failed"
  where
    insert v (c, t, q) = Value.insertCoin c t q v

-- | The results of the ops so far, by their place. One that is no Value, or that
-- failed, leaves its place empty, and reading that is an exception.
type Results = MVector.IOVector Value.Value

keep :: Results -> Int -> OpOut -> IO ()
keep results i = \case
  OutValue v -> MVector.write results i v
  _ -> pure ()

-- | Unified typed result so 'bench', 'digest', and 'nf' execute identical code paths.
data OpOut
  = OutValue !Value.Value
  | OutPolicies ![ByteString]
  | OutInteger !Integer
  | OutBool !Bool
  | OutData !Data
  | OutArray ![ByteString]
  | OutAccessors !Int !Int !Int !Int !Int

-- | Evaluates a result in full, for bench and time: nothing that an op leaves
-- undone gets into a later op, or past the end of a repetition. The walk through
-- a Value is the harness's own, over what PlutusCore.Value exports, and does not
-- call the candidate's `NFData`. What it cannot see is what 'runNf' looks for.
forceBenchOut :: OpOut -> ()
forceBenchOut = \case
  OutValue v ->
    Value.totalSize v
      `seq` Value.maxInnerSize v
      `seq` Value.negativeAmounts v
      `seq` each (`seq` ()) (Value.negativesByPolicy v)
      `seq` each (each (`seq` ())) (Value.unpack v)
  OutPolicies ps -> rnf ps
  OutInteger i -> rnf i
  OutBool b -> rnf b
  OutData d -> rnf d
  OutArray xs -> rnf xs
  OutAccessors a b c d e -> a `seq` b `seq` c `seq` d `seq` e `seq` ()
  where
    each :: (a -> ()) -> Map k a -> ()
    each f = Map.foldl' (\() x -> f x) ()

-- | Force result for `nf` (HeapWalk) and `digest`: evaluate `OutValue` only to
-- pure WHNF (never calling candidate `NFData` or forcing lazy fields via `unpack`)
-- so `HeapWalk.unevaluated` inspects the exact raw closures returned by the builtin.
forceNfOut :: OpOut -> ()
forceNfOut = \case
  OutValue v -> v `seq` ()
  out -> forceBenchOut out

evalOp :: Op Value.Value -> BuiltinResult OpOut
evalOp = \case
  OpInsertCoin v c t q -> OutValue <$> Value.insertCoin c t q v
  OpUnionValue a b -> OutValue <$> Value.unionValue a b
  OpUnValueData d -> OutValue <$> Value.unValueData d
  OpScaleValue s v -> OutValue <$> Value.scaleValue s v
  OpKeepPolicies ps v -> OutValue <$> Value.keepPolicies ps v
  OpDropPolicies ps v -> OutValue <$> Value.dropPolicies ps v
  OpPolicies v -> BuiltinSuccess (OutPolicies (Value.policies v))
  OpAssetCount v -> BuiltinSuccess (OutInteger (toInteger (Value.totalSize v)))
  OpLookupCoin c t v -> BuiltinSuccess (OutInteger (Value.lookupCoin c t v))
  OpValueContains a b -> OutBool <$> Value.valueContains a b
  OpValueData v -> OutData <$> Value.valueData v
  OpMultiIndexArray arr is -> OutArray <$> Arrays.multiIndexArray arr is
  OpAccessors v ->
    -- Exercises the exact accessors CEK ExMemoryUsage & downstream consumers rely on,
    -- defeating representations that omit caches and recompute them lazily on demand.
    let !ts = Value.totalSize v
        !mi = Value.maxInnerSize v
        !na = Value.negativeAmounts v
        !np = Map.size (Value.negativesByPolicy v)
        !ou = Map.size (Value.unpack v)
     in BuiltinSuccess (OutAccessors ts mi na np ou)
  OpChainNegFilter v c t q p -> do
    v1 <- Value.insertCoin c t q v
    v2 <- Value.dropPolicies [p] v1
    ok <- Value.valueContains v2 Value.empty
    pure (OutValue (if ok then v2 else Value.empty))

-- | Independently verify all 5 PlutusCore.Value invariants, codecs, and constructors.
checkValueInvariants :: Value.Value -> Maybe String
checkValueInvariants v
  | any Map.null (Map.elems outer) =
      Just "empty-inner-map"
  | any (any (== Value.zeroQuantity) . Map.elems) (Map.elems outer) =
      Just "zero-quantity"
  | Value.totalSize v /= expectedTotal =
      Just ("totalSize-mismatch:" <> show (Value.totalSize v) <> "/=" <> show expectedTotal)
  | Value.maxInnerSize v /= expectedMaxInner =
      Just ("maxInnerSize-mismatch:" <> show (Value.maxInnerSize v) <> "/=" <> show expectedMaxInner)
  | Value.negativesByPolicy v /= expectedNegs =
      Just "negativesByPolicy-mismatch"
  | Value.negativeAmounts v /= expectedNegTotal =
      Just ("negativeAmounts-mismatch:" <> show (Value.negativeAmounts v) <> "/=" <> show expectedNegTotal)
  | Value.pack outer /= v =
      Just "pack-roundtrip-mismatch"
  | CBOR.deserialiseOrFail (CBOR.serialise v) /= Right v =
      Just "cbor-roundtrip-mismatch"
  | Flat.unflat (Flat.flat v) /= Right v =
      Just "flat-roundtrip-mismatch"
  | otherwise = Nothing
  where
    outer = Value.unpack v
    innerSizes = Map.size <$> Map.elems outer
    expectedTotal = sum innerSizes
    expectedMaxInner = foldl' max 0 innerSizes
    countNeg = Map.foldl' (\ !acc q -> if q < Value.zeroQuantity then acc + 1 else acc) 0
    expectedNegs = Map.mapMaybe (\m -> let !c = countNeg m in if c == 0 then Nothing else Just c) outer
    expectedNegTotal = Map.foldl' (+) 0 expectedNegs

-- | Dual 64-bit FNV-1a digest (128 bits = 32 hex chars), pure and dependency-free.
digestBytes :: BSL.ByteString -> String
digestBytes lbs = pad16 h1 <> pad16 h2
  where
    (h1, h2) = BSL.foldlChunks step (0xcbf29ce484222325, 0x84222325cbf29ce4) lbs
    step (!a, !b) chunk = BS.foldl' stepW (a, b) chunk
    stepW (!a, !b) w =
      let !w64 = fromIntegral w :: Word64
          !a' = (a `xor` w64) * 0x100000001b3
          !b' = (b `xor` (w64 + 0x9e)) * 0x00000100000001b3
       in (a', b')
    pad16 :: Word64 -> String
    pad16 w = let s = showHex w "" in replicate (16 - length s) '0' <> s

digestOut :: OpOut -> String
digestOut = \case
  OutValue v ->
    case checkValueInvariants v of
      Just why -> "inv-fail " <> why
      Nothing ->
        let meta =
              ( Value.totalSize v
              , Value.maxInnerSize v
              , Value.negativeAmounts v
              , [(Value.unK c, n) | (c, n) <- Map.toAscList (Value.negativesByPolicy v)]
              , entries v
              , hash v
              )
            payload = CBOR.serialise meta <> CBOR.serialise v <> BSL.fromStrict (Flat.flat v)
         in "ok " <> digestBytes payload
  OutPolicies ps -> "ok " <> digestBytes (CBOR.serialise ps)
  OutInteger i -> "ok " <> digestBytes (CBOR.serialise i)
  OutBool b -> "ok " <> digestBytes (CBOR.serialise b)
  OutData d -> "ok " <> digestBytes (CBOR.serialise d)
  OutArray xs -> "ok " <> digestBytes (CBOR.serialise xs)
  OutAccessors a b c d e -> "ok " <> digestBytes (CBOR.serialise (a, b, c, d, e))

-- | An op's Value, and its entries if it was made from them.
type Input = (Maybe Entries, Value.Value)

-- | Goes through the ops of each repetition as bench does. For the first it does so
-- twice more, once for each way to make a Value from its entries. @run@ gives the
-- line for an op, and its result.
runOps :: (Op Input -> IO (String, Maybe OpOut)) -> [[Op Operand]] -> IO ()
runOps run each = forM_ (zip (True : repeat False) each) $ \(first, ops) -> do
  results <- MVector.new (length ops)
  let made make es = (,) (Just es) <$> evaluate (make es)
      chained = \case
        ResultOf i -> (,) Nothing <$> MVector.read results i
        Given es -> made inBulk es
      remade make = \case
        ResultOf i -> MVector.read results i >>= made make . Map.fromList . map (fmap Map.fromList) . entries
        Given es -> made make es
      pass source after = forM_ (zip [0 :: Int ..] ops) $ \(i, op) ->
        try (traverse source op >>= run >>= \r -> r <$ evaluate (length (fst r))) >>= \case
          Left e -> putStrLn (const "exc" (e :: SomeException))
          Right (line, out) -> putStrLn line >> for_ out (after i)
  pass chained (keep results)
  when first $ forM_ [inBulk, byCoins] $ \make -> pass (remade make) (\_ _ -> pure ())

digest :: Op Input -> IO (String, Maybe OpOut)
digest op = case [why | (Just es, v) <- toList op, why <- inputFault es v] of
  why : _ -> pure ("inv-fail input " <> why, Nothing)
  [] -> do
    out <- evaluate (forceResult (evalOp (snd <$> op)))
    pure (maybe "err" digestOut out, out)

entries :: Value.Value -> [(ByteString, [(ByteString, Integer)])]
entries v = [(Value.unK c, [(Value.unK t, Value.unQuantity q) | (t, q) <- ts]) | (c, ts) <- Value.toList v]

-- | What is wrong with a Value that was made from these entries.
inputFault :: Entries -> Value.Value -> [String]
inputFault es v = maybe id (:) (checkValueInvariants v) ["other-entries" | Map.toAscList (Map.toAscList <$> es) /= entries v]

nf :: Op Input -> IO (String, Maybe OpOut)
nf op = do
  -- Before the op, which may evaluate what is left in them.
  inputs <- mapM unevaluated [v | (Just _, v) <- toList op]
  out <- evaluate (forceResult (evalOp (snd <$> op)))
  walk <- mapM unevaluated out
  let line counts = "nf " <> show (sum (map fst counts)) <> " " <> show (sum (map snd counts))
  pure (maybe "err" (maybe "nf budget" line . sequence . (: inputs)) walk, out)

forceResult :: BuiltinResult OpOut -> Maybe OpOut
forceResult = \case
  BuiltinFailure _ _ -> Nothing
  BuiltinSuccess out -> forceNfOut out `seq` Just out
  BuiltinSuccessWithLogs _ out -> forceNfOut out `seq` Just out

-- | Runs an op, and evaluates its result in full.
runOp :: Op Value.Value -> IO (Maybe OpOut)
runOp op = case evalOp op of
  BuiltinFailure _ _ -> pure Nothing
  BuiltinSuccess out -> Just out <$ evaluate (forceBenchOut out)
  BuiltinSuccessWithLogs _ out -> Just out <$ evaluate (forceBenchOut out)
{-# NOINLINE runOp #-}

-- | An op of the program, with its place, and whether it is to run twice.
data Step = Step !Int !Bool !(Op Operand)

-- | The program of each repetition. Their names and amounts differ
-- ('loadWorkload'), so no repetition asks what another one did, and an answer that
-- a candidate has kept (a lazy top-level constant can) serves none of them. They
-- are all made before the clock, whatever the number of repetitions.
programs :: (String -> Bool) -> [[Op Operand]] -> [[Step]]
programs twice = map (zipWith (\i op -> Step i (twice (opName op)) op) [0 ..])

-- | All the ops, @reps@ times. No repetition sees a result of another one.
runBench :: [[Step]] -> Int -> IO ()
runBench each reps = forM_ (take reps (cycle each)) $ \program -> do
  results <- MVector.new (length program)
  forM_ program $ \(Step i twice op) -> do
    ready <- traverse (operand results) op
    when twice $ () <$ runOp ready
    runOp ready >>= mapM_ (keep results i)
  where
    operand results = \case
      ResultOf i -> MVector.read results i
      Given _ -> fail "bench takes no Value that is not the result of an op"

main :: IO ()
main =
  getArgs >>= \case
    ["digest", path] -> loadWorkload path >>= runOps digest
    ["nf", path] -> loadWorkload path >>= runOps nf
    ["bench", path, reps] -> do
      each <- load path (const False)
      runBench each (read reps)
    ["bench", path, reps, builtin] -> do
      each <- load path (== builtin)
      runBench each (read reps)
    ["time", path, reps] -> do
      each <- load path (const False)
      t0 <- getMonotonicTime
      runBench each (read reps)
      t1 <- getMonotonicTime
      print (t1 - t0)
    _ -> do
      hPutStrLn stderr "usage: plutus-v4-value-harness (digest | nf | bench | time) FILE [REPS [BUILTIN]]"
      exitFailure
  where
    load path twice = do
      each <- programs twice <$> loadWorkload path
      sequence_ [evaluate step | program <- each, step <- program]
      each <$ performMajorGC
