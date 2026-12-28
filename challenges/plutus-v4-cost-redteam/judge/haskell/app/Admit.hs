{-| admit FILE: would the ledger admit this Plutus V4 script at protocol version 12?

FILE is the raw Flat program. The ledger stores a script as that Flat in a CBOR byte string,
so it is wrapped here and given to the ledger's own @deserialiseScript@.

Exit 0 prints @admitted@; exit 1 prints @refused: \<reason\>@ on one line; exit 2 is any
other failure, with a message on stderr. -}
module Main (main) where

import Codec.Serialise (serialise)
import Control.Exception (SomeException, displayException, evaluate, try)
import Data.ByteString qualified as BS
import Data.ByteString.Lazy qualified as BSL
import Data.ByteString.Short (toShort)
import PlutusLedgerApi.Common
  ( MajorProtocolVersion (..)
  , PlutusLedgerLanguage (PlutusV4)
  , ScriptDecodeError
  , deserialiseScript
  )
import Prettyprinter (pretty)
import System.Environment (getArgs)
import System.Exit (ExitCode (..), exitWith)
import System.IO (hFlush, hPutStrLn, stderr, stdout)

main :: IO ()
main = do
  result <- try (getArgs >>= run) :: IO (Either SomeException ExitCode)
  case result of
    Right code -> exitWith code
    Left e -> hPutStrLn stderr ("admit: " ++ oneLine (displayException e)) >> exitWith (ExitFailure 2)

run :: [String] -> IO ExitCode
run [file] = do
  flat <- BS.readFile file
  verdict <- evaluate (admit flat)
  code <- case verdict of
    Nothing -> ExitSuccess <$ putStrLn "admitted"
    Just reason -> ExitFailure 1 <$ putStrLn ("refused: " ++ reason)
  hFlush stdout
  pure code
run _ = ioError (userError "usage: admit FILE")

-- | Nothing if the ledger admits the script, else why not.
admit :: BS.ByteString -> Maybe String
admit flat =
  case deserialiseScript PlutusV4 (MajorProtocolVersion 12) script of
    Right _ -> Nothing
    Left e -> Just $! oneLine (show (pretty (e :: ScriptDecodeError)))
  where
    script = toShort (BSL.toStrict (serialise flat))

-- | Printable ASCII on one line, whatever the script put in it and whatever the locale.
oneLine :: String -> String
oneLine = unwords . words . map (\c -> if c >= ' ' && c <= '~' then c else ' ')
