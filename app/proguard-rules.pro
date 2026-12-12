# R8 rules for the release build. MapLibre, kotlinx-coroutines and AndroidX bring their own rules in their AARs;
# org.json is part of Android. Classes named in the manifest (activities, services, receivers) are kept by AAPT.

# Shrink and optimise, but keep names: enum names are saved in preferences (JourneyAlerts) and must survive an
# update, and readable stack traces help with bug reports for this open-source app.
-dontobfuscate

# gtfs-realtime-bindings is built on the full protobuf runtime, which reaches the generated message classes and
# their accessors by reflection (GeneratedMessageV3.FieldAccessorTable).
-keep class com.google.transit.realtime.** { *; }
-keep class * extends com.google.protobuf.GeneratedMessageV3 { *; }
-keep class * extends com.google.protobuf.GeneratedMessageV3$Builder { *; }
-keepclassmembers class * extends com.google.protobuf.GeneratedMessageV3 {
    public static ** getDescriptor();
    public static ** parseFrom(...);
}
-dontwarn com.google.protobuf.**

# xz for Java references optional classes that Android does not ship.
-dontwarn org.tukaani.xz.**
