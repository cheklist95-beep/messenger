import 'package:flutter/foundation.dart' show compute;
import 'package:flutter_vodozemac/flutter_vodozemac.dart' as vodozemac;
import 'package:matrix/matrix.dart';

NativeImplementations createMatrixNativeImplementations() => NativeImplementationsIsolate(
  compute,
  vodozemacInit: () => vodozemac.init(),
);
