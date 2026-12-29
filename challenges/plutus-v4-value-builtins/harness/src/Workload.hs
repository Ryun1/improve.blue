{-# LANGUAGE BangPatterns #-}
{-# LANGUAGE DeriveTraversable #-}
{-# LANGUAGE LambdaCase #-}
{-# LANGUAGE OverloadedStrings #-}

-- | Deterministic line-based workload loader and operation model for
-- PlutusCore.Value and PlutusCore.Arrays builtins.
--
-- What it loads is plain data: 'Data', byte strings and integers. A Value that an
-- operation takes is the result of an earlier operation, by its place in the list.
-- Only verify's own cases take some from their entries ('Entries') as well.
-- This module imports neither PlutusCore.Value nor PlutusCore.Arrays, so no code
-- of a candidate has touched anything that is loaded.
--
-- Wire format (UTF-8 lines, '#' comments and blank lines ignored):
--   DEFVAL     <id> <entries>                    entries = 'NONE' or ';' separated c:t=q (c,t hex or '_' for empty bytes),
--                                                each c:t once and no q = 0
--   DEFDATA    <id> <tokens...>                  prefix tree: I <int> | B <hex|_> | M <n> k v ... | L <n> ... | C <tag> <n> ...
--   DEFARR     <id> <items>                      'NONE' or ',' separated hex ByteStrings ('_' = empty bytes)
--   NAMES      <hex of 256 bytes>                a repetition after the first: byte b of a name becomes the b-th of these
--   ONCE                                         the ops after it belong to the first repetition alone
--   OP         <builtin> <args...>               builtin operations referencing defined ids; a Value is '@' and
--                                                the place of an earlier OP, from 0, or the id of a DEFVAL
--                                                ('multiIndexArrayScattered' builds a GHC.Compact
--                                                scattered index list matching Benchmarks/Arrays.hs)
module Workload
  ( Op (..)
  , Operand (..)
  , Entries
  , opName
  , loadWorkload
  ) where

import Control.DeepSeq (force, rnf)
import Control.Exception (evaluate)
import Control.Monad (forM)
import Data.Bits (bit, shiftR, (.&.))
import Data.ByteString (ByteString)
import qualified Data.ByteString as BS
import qualified Data.ByteString.Char8 as BC
import Data.IntMap.Strict (IntMap)
import Data.List (partition, sortOn)
import qualified Data.IntMap.Strict as IntMap
import Data.Map.Strict (Map)
import qualified Data.Map.Strict as Map
import Data.Vector.Strict (Vector)
import qualified Data.Vector.Strict as Vector
import Data.Word (Word64, Word8)
import GHC.Compact (compact, compactAdd, getCompact)

import PlutusCore.Data (Data (..))

-- | What a Value holds, as plain data: for each currency its tokens and their
-- amounts. No currency is without tokens, and no amount is zero.
type Entries = Map ByteString (Map ByteString Integer)

-- | Where an operation's Value comes from.
data Operand
  = ResultOf !Int
  | Given !Entries

-- | An operation on Values given as @v@: 'Operand' in the workload, and
-- PlutusCore.Value's own type when it runs.
data Op v
  = OpInsertCoin !v !ByteString !ByteString !Integer
  | OpUnionValue !v !v
  | OpUnValueData !Data
  | OpScaleValue !Integer !v
  | OpKeepPolicies ![ByteString] !v
  | OpDropPolicies ![ByteString] !v
  | OpPolicies !v
  | OpAssetCount !v
  | OpLookupCoin !ByteString !ByteString !v
  | OpValueContains !v !v
  | OpValueData !v
  | OpMultiIndexArray !(Vector ByteString) ![Integer]
  | OpAccessors !v
  | OpChainNegFilter !v !ByteString !ByteString !Integer !ByteString
  deriving (Functor, Foldable, Traversable)

opName :: Op v -> String
opName = \case
  OpInsertCoin {} -> "insertCoin"
  OpUnionValue {} -> "unionValue"
  OpUnValueData {} -> "unValueData"
  OpScaleValue {} -> "scaleValue"
  OpKeepPolicies {} -> "keepPolicies"
  OpDropPolicies {} -> "dropPolicies"
  OpPolicies {} -> "policies"
  OpAssetCount {} -> "assetCount"
  OpLookupCoin {} -> "lookupCoin"
  OpValueContains {} -> "valueContains"
  OpValueData {} -> "valueData"
  OpMultiIndexArray {} -> "multiIndexArray"
  OpAccessors {} -> "accessors"
  OpChainNegFilter {} -> "chainNegFilter"

-- | The entries of a Value with exact totalSize = n (for the 40,000/40,001 boundary).
sizedEntries :: Int -> Entries
sizedEntries n = nested [(mkKey4 0x70 (i `div` 250), mkKey4 0x74 (i `mod` 250), 1) | i <- [0 .. n - 1]]

nested :: [(ByteString, ByteString, Integer)] -> Entries
nested triples = Map.fromListWith (flip Map.union) [(c, Map.singleton t q) | (c, t, q) <- triples]

mkKey4 :: Word8 -> Int -> ByteString
mkKey4 tag i =
  BS.pack
    [ tag
    , fromIntegral ((i `shiftR` 16) .&. 0xff)
    , fromIntegral ((i `shiftR` 8) .&. 0xff)
    , fromIntegral (i .&. 0xff)
    ]

-- | Internal parsed operation before IO materialization of scattered compact lists.
data ParsedOp
  = PlainOp !(Op Operand)
  | ScatteredArrayOp !(Vector ByteString) ![Integer]

-- | The op for another repetition: names, and the places in an array, renamed by a
-- permutation of the bytes, and the amounts in Data @r@ further from zero.
-- What is equal stays equal, so all sizes stay, but nothing keeps its order.
-- The arrays stay: to know one again, code has to read its items.
vary :: ByteString -> Integer -> ParsedOp -> ParsedOp
vary bytes r = \case
  ScatteredArrayOp arr is -> ScatteredArrayOp arr (place <$> is)
  PlainOp op -> PlainOp $ case given <$> op of
    OpInsertCoin v c t q -> OpInsertCoin v (name c) (name t) q
    OpUnValueData d -> OpUnValueData (datum d)
    OpKeepPolicies ps v -> OpKeepPolicies (name <$> ps) v
    OpDropPolicies ps v -> OpDropPolicies (name <$> ps) v
    OpLookupCoin c t v -> OpLookupCoin (name c) (name t) v
    OpMultiIndexArray arr is -> OpMultiIndexArray arr (place <$> is)
    OpChainNegFilter v c t q p -> OpChainNegFilter v (name c) (name t) q (name p)
    same -> same
  where
    name = BS.map (BS.index bytes . fromIntegral)
    place i
      | i >= 0 && i < 256 = toInteger (BS.index bytes (fromInteger i))
      | otherwise = i
    given = \case
      Given es -> Given (Map.mapKeys name (Map.mapKeys name <$> es))
      result -> result
    datum = \case
      -- Keys that were in order are put in order again. Others are a case of verify's.
      Map kvs -> Map ((if inOrder (fst <$> kvs) then sortOn fst else id) [(datum k, datum v) | (k, v) <- kvs])
      B b -> B (name b)
      I q -> I (q + signum q * r)
      d -> d
    inOrder ks = and (zipWith (<) ks (drop 1 ks))

-- | The ops of each repetition, evaluated in full. The first has all of the file,
-- as it is. Each NAMES line makes another one, without the ops that follow ONCE.
loadWorkload :: FilePath -> IO [[Op Operand]]
loadWorkload path = do
  raw <- BS.readFile path
  let isOp = ("OP " `BS.isPrefixOf`)
      repeated = length (filter isOp (takeWhile (/= "ONCE") (BC.lines raw)))
      (renamings, rest) = partition ("NAMES " `BS.isPrefixOf`) (BC.lines raw)
      parsed = (,) <$> mapM parseNames renamings <*> parseLines (filter (/= "ONCE") rest) IntMap.empty IntMap.empty IntMap.empty []
  case parsed of
    Left err -> fail ("workload parse error: " <> err)
    Right (names, ops) -> forM (ops : [vary bytes r <$> take repeated ops | (r, bytes) <- zip [1 ..] names]) $ \program -> do
      made <- mapM materializeOp program
      made <$ mapM_ (evaluate . forceOp) made
  where
    parseNames line = do
      bytes <- decodeHex (BS.drop 6 line)
      if BS.sort bytes == BS.pack [0 .. 255] then Right bytes else Left "NAMES that is no permutation"

materializeOp :: ParsedOp -> IO (Op Operand)
materializeOp (PlainOp op) = pure op
materializeOp (ScatteredArrayOp arr idxs) = do
  let seed0 = fromIntegral (length idxs * 131 + Vector.length arr * 17) :: Word64
  scattered <- mkScatteredList (deterministicGapWidths seed0) idxs
  pure (OpMultiIndexArray arr scattered)

-- | Mirror upstream Benchmarks/Arrays.hs Note [Scattered index lists]:
-- interleave index cons cells with variable-stride 256-byte spacer Integers inside
-- a GHC.Compact region so major GC preserves the layout and hardware prefetchers
-- cannot lock onto a constant stride.
mkScatteredList :: [Int] -> [Integer] -> IO [Integer]
mkScatteredList gapWidths values = do
  region <- compact ()
  let go _ acc [] = pure acc
      go (width : widths) acc (v : vs) = do
        -- One spacer as large as `width` of upstream's: the same gap for one call.
        _ <- compactAdd region (spacers Vector.! width)
        acc' <- getCompact <$> compactAdd region (v : acc)
        go widths acc' vs
      go [] acc _ = pure acc
  go gapWidths [] (reverse values)

spacers :: Vector Integer
spacers = Vector.generate 31 (\width -> bit (2048 * width))
{-# NOINLINE spacers #-}

-- | Deterministic variable gap widths in [2..30] (mean 16 -> ~4 KiB/gap), no RNG package needed.
deterministicGapWidths :: Word64 -> [Int]
deterministicGapWidths = go
  where
    go !s =
      let !s' = s * 6364136223846793005 + 1442695040888963407
          !w = 2 + fromIntegral ((s' `shiftR` 33) `mod` 29)
       in w : go s'

forceOp :: Op Operand -> ()
forceOp op = foldr (seq . forceOperand) () op `seq` case op of
  OpInsertCoin _ c t q -> rnf (c, t, q)
  OpUnionValue _ _ -> ()
  OpUnValueData d -> rnf d
  OpScaleValue c _ -> rnf c
  OpKeepPolicies ps _ -> rnf ps
  OpDropPolicies ps _ -> rnf ps
  OpPolicies _ -> ()
  OpAssetCount _ -> ()
  OpLookupCoin c t _ -> rnf (c, t)
  OpValueContains _ _ -> ()
  OpValueData _ -> ()
  OpMultiIndexArray arr is -> Vector.length arr `seq` rnf is
  OpAccessors _ -> ()
  OpChainNegFilter _ c t q p -> rnf (c, t, q, p)

forceOperand :: Operand -> ()
forceOperand = \case
  ResultOf i -> rnf i
  Given es -> rnf es

parseLines
  :: [ByteString]
  -> IntMap Entries
  -> IntMap Data
  -> IntMap (Vector ByteString)
  -> [ParsedOp]
  -> Either String [ParsedOp]
parseLines [] _ _ _ acc = Right (reverse acc)
parseLines (ln : rest) vals datas arrs acc =
  case BC.words ln of
    [] -> parseLines rest vals datas arrs acc
    (w : _) | "#" `BS.isPrefixOf` w -> parseLines rest vals datas arrs acc
    ("DEFVAL" : sid : spec : []) -> do
      vid <- parseInt sid
      v <- parseEntries spec
      parseLines rest (IntMap.insert vid (force v) vals) datas arrs acc
    ("DEFDATA" : sid : toks) -> do
      did <- parseInt sid
      (d, leftover) <- parseData toks
      if null leftover
        then parseLines rest vals (IntMap.insert did (force d) datas) arrs acc
        else Left ("trailing DEFDATA tokens for id " <> show sid)
    ("DEFARR" : sid : spec : []) -> do
      aid <- parseInt sid
      items <- parseHexList spec
      let !vec = Vector.fromList items
      parseLines rest vals datas (IntMap.insert aid vec arrs) acc
    ("OP" : kind : args) -> do
      op <- parseOp vals datas arrs kind args
      parseLines rest vals datas arrs (op : acc)
    _ -> Left ("unrecognised line: " <> show (BS.take 80 ln))

parseOp
  :: IntMap Entries
  -> IntMap Data
  -> IntMap (Vector ByteString)
  -> ByteString
  -> [ByteString]
  -> Either String ParsedOp
parseOp vals datas arrs kind args = case (kind, args) of
  ("insertCoin", [sv, sc, st, sq]) ->
    PlainOp <$> (OpInsertCoin <$> getVal sv <*> decodeHex sc <*> decodeHex st <*> parseInteger sq)
  ("unionValue", [sa, sb]) ->
    PlainOp <$> (OpUnionValue <$> getVal sa <*> getVal sb)
  ("unValueData", [sd]) ->
    PlainOp <$> (OpUnValueData <$> getData sd)
  ("scaleValue", [ss, sv]) ->
    PlainOp <$> (OpScaleValue <$> parseInteger ss <*> getVal sv)
  ("keepPolicies", [sv, sps]) ->
    PlainOp <$> (flip OpKeepPolicies <$> getVal sv <*> parseHexList sps)
  ("dropPolicies", [sv, sps]) ->
    PlainOp <$> (flip OpDropPolicies <$> getVal sv <*> parseHexList sps)
  ("policies", [sv]) ->
    PlainOp <$> (OpPolicies <$> getVal sv)
  ("assetCount", [sv]) ->
    PlainOp <$> (OpAssetCount <$> getVal sv)
  ("lookupCoin", [sv, sc, st]) -> do
    v <- getVal sv
    c <- decodeHex sc
    t <- decodeHex st
    pure (PlainOp (OpLookupCoin c t v))
  ("valueContains", [sa, sb]) ->
    PlainOp <$> (OpValueContains <$> getVal sa <*> getVal sb)
  ("valueData", [sv]) ->
    PlainOp <$> (OpValueData <$> getVal sv)
  ("multiIndexArray", [sa, sis]) ->
    PlainOp <$> (OpMultiIndexArray <$> getArr sa <*> parseIntList sis)
  ("multiIndexArrayScattered", [sa, sis]) ->
    ScatteredArrayOp <$> getArr sa <*> parseIntList sis
  ("accessors", [sv]) ->
    PlainOp <$> (OpAccessors <$> getVal sv)
  ("valueDataBoundary", [sn]) ->
    PlainOp <$> (OpValueData . Given . sizedEntries <$> parseInt sn)
  ("chainNegFilter", [sv, sc, st, sq, sp]) ->
    PlainOp <$> (OpChainNegFilter <$> getVal sv <*> decodeHex sc <*> decodeHex st <*> parseInteger sq <*> decodeHex sp)
  _ -> Left ("invalid OP " <> show kind <> " args=" <> show args)
  where
    getVal s
      | Just ('@', i) <- BC.uncons s = ResultOf <$> parseInt i
      | otherwise = do
          i <- parseInt s
          maybe (Left ("unknown DEFVAL id " <> show s)) (Right . Given) (IntMap.lookup i vals)
    getData s = do
      i <- parseInt s
      maybe (Left ("unknown DEFDATA id " <> show s)) Right (IntMap.lookup i datas)
    getArr s = do
      i <- parseInt s
      maybe (Left ("unknown DEFARR id " <> show s)) Right (IntMap.lookup i arrs)

parseEntries :: ByteString -> Either String Entries
parseEntries "NONE" = Right Map.empty
parseEntries spec = do
  triples <- mapM parseTriple (BC.split ';' spec)
  let es = nested triples
  if sum (Map.size <$> es) == length triples && all (notElem 0) es
    then Right es
    else Left "DEFVAL with an entry twice, or a zero amount"
  where
    parseTriple entry = case BC.split ':' entry of
      [c, tq] | [t, q] <- BC.split '=' tq -> (,,) <$> decodeHex c <*> decodeHex t <*> parseInteger q
      _ -> Left ("malformed DEFVAL entry: " <> show entry)

parseData :: [ByteString] -> Either String (Data, [ByteString])
parseData [] = Left "unexpected end of DEFDATA"
parseData ("I" : n : rest) = do
  i <- parseInteger n
  Right (I i, rest)
parseData ("B" : h : rest) = do
  bs <- decodeHex h
  Right (B bs, rest)
parseData ("M" : sn : rest) = do
  n <- parseInt sn
  (pairs, rest') <- parsePairs n rest
  Right (Map pairs, rest')
parseData ("L" : sn : rest) = do
  n <- parseInt sn
  (elems, rest') <- parseElems n rest
  Right (List elems, rest')
parseData ("C" : stag : sn : rest) = do
  tag <- parseInteger stag
  n <- parseInt sn
  (elems, rest') <- parseElems n rest
  Right (Constr tag elems, rest')
parseData (tok : _) = Left ("unknown Data tag: " <> show tok)

parsePairs :: Int -> [ByteString] -> Either String ([(Data, Data)], [ByteString])
parsePairs 0 toks = Right ([], toks)
parsePairs n toks = do
  (k', t1) <- parseData toks
  (v', t2) <- parseData t1
  (rest, t3) <- parsePairs (n - 1) t2
  Right ((k', v') : rest, t3)

parseElems :: Int -> [ByteString] -> Either String ([Data], [ByteString])
parseElems 0 toks = Right ([], toks)
parseElems n toks = do
  (x, t1) <- parseData toks
  (xs, t2) <- parseElems (n - 1) t1
  Right (x : xs, t2)

-- | 'NONE' = empty list; '_' = singleton list containing empty ByteString.
parseHexList :: ByteString -> Either String [ByteString]
parseHexList "NONE" = Right []
parseHexList s = mapM decodeHex (BC.split ',' s)

parseIntList :: ByteString -> Either String [Integer]
parseIntList "NONE" = Right []
parseIntList s = mapM parseInteger (BC.split ',' s)

parseInt :: ByteString -> Either String Int
parseInt s = case BC.readInt s of
  Just (x, "") -> Right x
  _ -> Left ("invalid Int: " <> show s)

parseInteger :: ByteString -> Either String Integer
parseInteger s = case BC.readInteger s of
  Just (x, "") -> Right x
  _ -> Left ("invalid Integer: " <> show s)

decodeHex :: ByteString -> Either String ByteString
decodeHex "_" = Right BS.empty
decodeHex s
  | even (BS.length s) && BS.all isHex s =
      Right (fst (BS.unfoldrN (BS.length s `div` 2) (\i -> Just (nib i * 16 + nib (i + 1), i + 2)) 0))
  | otherwise = Left ("invalid hex: " <> show s)
  where
    isHex w = isDigit w || w >= 97 && w <= 102
    isDigit w = w >= 48 && w <= 57
    nib i = let w = BS.index s i in if isDigit w then w - 48 else w - 87
