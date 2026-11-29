// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.IO;

namespace DoodleverseMinerSetup
{
    internal static class BuildChecks
    {
        private static int Main(string[] args)
        {
            try
            {
                using (var zip = File.OpenRead(args[0])) Package.VerifyZip(zip, BuildInfo.Release);
                Console.WriteLine("Verified the desktop miner ZIP and all file checksums.");
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.Message);
                return 1;
            }
        }
    }
}
